//! Transactional application settings with credentials stored by stable provider ID.
use super::model_config::{
    AIConfig, ModelProviderProfile, ModelSelection, validate_model_configuration,
};
use super::translation_memory::lock_file_writer;
use crate::{error::AppError, utils::paths};
use parking_lot::{MappedRwLockReadGuard, RwLock, RwLockReadGuard};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Arc,
};
use tokio::sync::OnceCell;
#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct ConfigVersionInfo {
    #[cfg_attr(feature = "ts-rs", ts(type = "number"))]
    pub version: u64,
    pub timestamp: String,
    pub default_model: Option<ModelSelection>,
    pub config_count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, rename_all = "camelCase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct AppConfig {
    pub model_providers: Vec<ModelProviderProfile>,
    pub default_model: Option<ModelSelection>,
    pub use_translation_memory: bool,
    pub log_level: String,
    pub batch_size: usize,
    #[cfg_attr(feature = "ts-rs", ts(type = "number"))]
    pub timeout_seconds: u64,
    pub system_prompt: Option<String>,
    pub log_retention_days: Option<u32>,
    pub log_max_size: Option<u32>,
    pub log_max_count: Option<u32>,
    #[cfg_attr(feature = "ts-rs", ts(type = "number"))]
    pub config_version: u64,
    pub last_modified: Option<String>,
}

impl Default for AppConfig {
    fn default() -> Self {
        Self {
            model_providers: Vec::new(),
            default_model: None,
            use_translation_memory: true,
            log_level: "info".into(),
            batch_size: 10,
            timeout_seconds: 30,
            system_prompt: None,
            log_retention_days: Some(7),
            log_max_size: Some(128),
            log_max_count: Some(8),
            config_version: 0,
            last_modified: None,
        }
    }
}

impl AppConfig {
    pub fn active_model(&self) -> Result<AIConfig, AppError> {
        let selected = self
            .default_model
            .as_ref()
            .ok_or_else(|| AppError::config("请在 AI 设置中选择默认模型"))?;
        self.model_providers
            .iter()
            .find(|provider| provider.id == selected.provider_id)
            .ok_or_else(|| AppError::config("默认模型的供应商不存在"))?
            .resolve(&selected.model_id)
    }
}

#[derive(Default, Serialize, Deserialize)]
struct ConfigSecrets {
    #[serde(default)]
    provider_keys: BTreeMap<String, String>,
}

#[derive(Default, PartialEq)]
struct DiskPair {
    public: Option<[u8; 32]>,
    secrets: Option<[u8; 32]>,
}

fn read_optional(path: &Path) -> Result<Option<Vec<u8>>, AppError> {
    match fs::read(path) {
        Ok(bytes) => Ok(Some(bytes)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

impl DiskPair {
    fn from_bytes(public: Option<&[u8]>, secrets: Option<&[u8]>) -> Self {
        Self {
            public: public.map(|bytes| Sha256::digest(bytes).into()),
            secrets: secrets.map(|bytes| Sha256::digest(bytes).into()),
        }
    }
}

struct LoadedConfig {
    config: Box<AppConfig>,
    disk: DiskPair,
}

#[derive(Clone)]
pub struct ConfigDraft {
    config_path: Arc<PathBuf>,
    secrets_path: Arc<PathBuf>,
    state: Arc<RwLock<LoadedConfig>>,
    load_error: Option<String>,
}

static GLOBAL_CONFIG: OnceCell<ConfigDraft> = OnceCell::const_new();

impl ConfigDraft {
    fn default_path() -> PathBuf {
        paths::app_home_dir()
            .map(|path| path.join("config.json"))
            .unwrap_or_else(|_| {
                dirs::home_dir()
                    .unwrap_or_else(|| PathBuf::from("."))
                    .join(".po-translator/config.json")
            })
    }

    pub async fn global() -> &'static Self {
        GLOBAL_CONFIG
            .get_or_init(|| async {
                let path = Self::default_path();
                Self::new(Some(path.clone())).unwrap_or_else(|error| {
                    log::error!("配置加载失败，保留原文件并阻止覆盖: {error}");
                    Self::from_config(path, AppConfig::default(), Some(error.to_string()))
                })
            })
            .await
    }

    fn from_config(path: PathBuf, config: AppConfig, load_error: Option<String>) -> Self {
        let stem = path
            .file_stem()
            .and_then(|name| name.to_str())
            .unwrap_or("config");
        let secrets_path = path.with_file_name(format!("{stem}.secrets.json"));
        Self {
            config_path: Arc::new(path),
            secrets_path: Arc::new(secrets_path),
            state: Arc::new(RwLock::new(LoadedConfig {
                config: Box::new(config),
                disk: DiskPair::default(),
            })),
            load_error,
        }
    }

    pub fn new(path: Option<PathBuf>) -> Result<Self, AppError> {
        let path = path.unwrap_or_else(Self::default_path);
        let _reader = lock_file_writer(&path)?;
        let public = read_optional(&path)?;
        let config: AppConfig = if let Some(bytes) = public.as_deref() {
            serde_json::from_slice(bytes)
                .map_err(|error| AppError::config(format!("配置文件无法解析: {error}")))?
        } else {
            AppConfig::default()
        };
        // Existing profiles must remain editable if their transport policy has tightened.
        // Public fields are validated here. Resolving or saving uses the hydrated key.
        validate_model_configuration(&config.model_providers, config.default_model.as_ref())?;
        let manager = Self::from_config(path, config, None);
        let credentials = read_optional(&manager.secrets_path)?;
        if let Some(bytes) = credentials.as_deref() {
            let secrets: ConfigSecrets = serde_json::from_slice(bytes)
                .map_err(|error| AppError::config(format!("凭据文件无法解析: {error}")))?;
            for provider in &mut manager.state.write().config.model_providers {
                provider.api_key = secrets
                    .provider_keys
                    .get(&provider.id)
                    .cloned()
                    .unwrap_or_default();
            }
        }
        manager.state.write().disk =
            DiskPair::from_bytes(public.as_deref(), credentials.as_deref());
        Ok(manager)
    }

    fn disk_pair(&self) -> Result<DiskPair, AppError> {
        Ok(DiskPair::from_bytes(
            read_optional(&self.config_path)?.as_deref(),
            read_optional(&self.secrets_path)?.as_deref(),
        ))
    }

    pub fn data(&self) -> MappedRwLockReadGuard<'_, Box<AppConfig>> {
        RwLockReadGuard::map(self.state.read(), |state| &state.config)
    }

    pub fn ensure_loaded(&self) -> Result<(), AppError> {
        match &self.load_error {
            Some(error) => Err(AppError::config(format!(
                "配置加载失败，原文件已保留: {error}"
            ))),
            None => Ok(()),
        }
    }

    /// Read, validate, persist and publish under one lock; failed writes never change live state.
    pub fn transaction(
        &self,
        update: impl FnOnce(&mut AppConfig) -> Result<(), AppError>,
    ) -> Result<(), AppError> {
        let mut state = self.state.write();
        self.ensure_loaded()?;
        let mut next = state.config.clone();
        update(&mut next)?;
        let _writer = lock_file_writer(&self.config_path)?;
        if self.disk_pair()? != state.disk {
            return Err(AppError::config(
                "配置或凭据已被其他实例修改，请重启应用后重试",
            ));
        }
        let disk = self.commit(&mut next, &state.config)?;
        *state = LoadedConfig { config: next, disk };
        Ok(())
    }

    fn commit(&self, config: &mut AppConfig, previous: &AppConfig) -> Result<DiskPair, AppError> {
        if let Err(error) =
            validate_model_configuration(&config.model_providers, config.default_model.as_ref())
        {
            // Old HTTP profiles remain unusable but must be repairable one at a time.
            let mut checked = config.model_providers.clone();
            let mut retained = false;
            for profile in &mut checked {
                let newly_selected = config.default_model != previous.default_model
                    && config
                        .default_model
                        .as_ref()
                        .is_some_and(|s| s.provider_id == profile.id);
                if !newly_selected
                    && super::model_config::validate_provider_url(
                        &profile.base_url,
                        &profile.api_key,
                    )
                    .is_err()
                    && previous.model_providers.iter().any(|old| {
                        old.id == profile.id
                            && old.api_key == profile.api_key
                            && old.same_endpoint(profile)
                    })
                {
                    profile.api_key.clear();
                    retained = true;
                }
            }
            if !retained {
                return Err(error);
            }
            validate_model_configuration(&checked, config.default_model.as_ref())?;
        }
        config.config_version = previous
            .config_version
            .checked_add(1)
            .ok_or_else(|| AppError::config("配置版本号已达上限"))?;
        config.last_modified = Some(chrono::Utc::now().to_rfc3339());
        self.sanitize_migration_backups()?;
        let secrets = ConfigSecrets {
            provider_keys: config
                .model_providers
                .iter()
                .map(|provider| (provider.id.clone(), provider.api_key.clone()))
                .collect(),
        };
        let old_secrets = if self.secrets_path.exists() {
            Some(fs::read(&*self.secrets_path)?)
        } else {
            None
        };
        let secrets = serde_json::to_vec_pretty(&secrets)?;
        let public = serde_json::to_vec_pretty(config)?;
        write_atomic(&self.secrets_path, &secrets)?;
        if let Err(error) = write_atomic(&self.config_path, &public) {
            if let Some(bytes) = old_secrets {
                write_atomic(&self.secrets_path, &bytes)?;
            } else if self.secrets_path.is_file() {
                fs::remove_file(&*self.secrets_path)?;
            }
            return Err(error);
        }
        Ok(DiskPair::from_bytes(Some(&public), Some(&secrets)))
    }

    // Run before changing either active file. A cleanup failure leaves the live pair intact.
    fn sanitize_migration_backups(&self) -> Result<(), AppError> {
        let parent = self
            .config_path
            .parent()
            .filter(|p| !p.as_os_str().is_empty())
            .unwrap_or(Path::new("."));
        if !parent.is_dir() {
            return Ok(());
        }
        let backup_prefix = |path: &Path| {
            format!(
                "{}.before-provider-models.",
                path.file_stem().unwrap_or_default().to_string_lossy()
            )
        };
        let public_prefix = backup_prefix(&self.config_path);
        let secret_prefix = backup_prefix(&self.secrets_path);
        for entry in fs::read_dir(parent)? {
            let entry = entry?;
            let name = entry.file_name();
            let name = name.to_string_lossy();
            let matches = |prefix: &str| {
                name.strip_prefix(prefix)
                    .and_then(|s| s.strip_suffix(".json"))
                    .is_some_and(|s| uuid::Uuid::try_parse(s).is_ok())
            };
            let secret = matches(&secret_prefix);
            if !secret && !matches(&public_prefix) {
                continue;
            }
            let ty = entry.file_type()?;
            if ty.is_symlink() || (secret && ty.is_file()) {
                fs::remove_file(entry.path())?;
            } else if ty.is_file() {
                let mut backup: serde_json::Value =
                    serde_json::from_slice(&fs::read(entry.path())?)?;
                if strip_legacy_credentials(&mut backup) {
                    write_atomic(&entry.path(), &serde_json::to_vec_pretty(&backup)?)?;
                }
            }
        }
        if !self.config_path.is_file() {
            return Ok(());
        }
        let mut value: serde_json::Value = serde_json::from_slice(&fs::read(&*self.config_path)?)?;
        if value.get("aiConfigs").is_none() && value.get("apiKey").is_none() {
            return Ok(());
        }
        strip_legacy_credentials(&mut value);
        let suffix = uuid::Uuid::new_v4();
        write_atomic(
            &self
                .config_path
                .with_extension(format!("before-provider-models.{suffix}.json")),
            &serde_json::to_vec_pretty(&value)?,
        )
    }
}

fn strip_legacy_credentials(value: &mut serde_json::Value) -> bool {
    let mut changed = false;
    match value {
        serde_json::Value::Object(fields) => fields.retain(|key, child| {
            let field = key.replace(['_', '-'], "").to_ascii_lowercase();
            if matches!(
                field.as_str(),
                "apikey"
                    | "apikeys"
                    | "xapikey"
                    | "providerkeys"
                    | "password"
                    | "authorization"
                    | "token"
                    | "accesstoken"
                    | "refreshtoken"
                    | "secret"
                    | "credentials"
            ) {
                changed = true;
                return false;
            }
            if matches!(field.as_str(), "baseurl" | "apiurl")
                && let Some(raw) = child.as_str()
            {
                let Ok(mut url) = reqwest::Url::parse(raw) else {
                    changed = true;
                    return false;
                };
                if !url.username().is_empty()
                    || url.password().is_some()
                    || url.query().is_some()
                    || url.fragment().is_some()
                {
                    changed = true;
                    if url.set_password(None).is_err() || url.set_username("").is_err() {
                        return false;
                    }
                    url.set_query(None);
                    url.set_fragment(None);
                    *child = serde_json::Value::String(url.into());
                }
            }
            changed |= strip_legacy_credentials(child);
            true
        }),
        serde_json::Value::Array(items) => {
            for item in items {
                changed |= strip_legacy_credentials(item);
            }
        }
        _ => {}
    }
    changed
}

fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), AppError> {
    let parent = path.parent().unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let mut file = tempfile::NamedTempFile::new_in(parent)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(path)
        .map_err(|error| AppError::config(format!("保存配置失败: {}", error.error)))?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::super::model_config::{ModelApi, ModelDefinition};
    use super::*;

    fn provider(id: &str, key: &str) -> ModelProviderProfile {
        ModelProviderProfile {
            id: id.into(),
            display_name: id.into(),
            catalog_provider_id: None,
            api: ModelApi::OpenaiCompletions,
            base_url: "http://localhost:8080/v1".into(),
            models: vec![ModelDefinition {
                id: "model".into(),
                name: None,
                context_window: None,
                max_tokens: None,
            }],
            proxy: None,
            api_key: key.into(),
        }
    }

    #[test]
    fn stable_credentials_survive_reordering_and_are_write_only() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let manager = ConfigDraft::new(Some(path.clone())).unwrap();
        manager
            .transaction(|config| {
                config.model_providers = vec![
                    provider("first", "secret-first"),
                    provider("second", "secret-second"),
                ];
                Ok(())
            })
            .unwrap();
        manager
            .transaction(|config| {
                config.model_providers.reverse();
                Ok(())
            })
            .unwrap();
        assert!(!fs::read_to_string(&path).unwrap().contains("secret-"));
        let loaded = ConfigDraft::new(Some(path)).unwrap();
        assert_eq!(loaded.data().model_providers[0].api_key, "secret-second");
        assert_eq!(loaded.data().model_providers[1].api_key, "secret-first");
        assert_eq!(loaded.data().config_version, 2);
    }

    #[test]
    fn failed_validation_and_write_keep_live_config_and_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let manager = ConfigDraft::new(Some(path.clone())).unwrap();
        manager
            .transaction(|config| {
                config.model_providers = vec![provider("local", "original")];
                Ok(())
            })
            .unwrap();
        assert!(
            manager
                .transaction(|config| {
                    config.default_model = Some(ModelSelection {
                        provider_id: "local".into(),
                        model_id: "missing".into(),
                    });
                    Ok(())
                })
                .is_err()
        );
        assert!(manager.data().default_model.is_none());
        fs::remove_file(&path).unwrap();
        fs::create_dir(&path).unwrap();
        assert!(
            manager
                .transaction(|config| {
                    config.model_providers[0].api_key = "changed".into();
                    Ok(())
                })
                .is_err()
        );
        assert_eq!(manager.data().model_providers[0].api_key, "original");
        let secrets: ConfigSecrets = serde_json::from_str(
            &fs::read_to_string(dir.path().join("config.secrets.json")).unwrap(),
        )
        .unwrap();
        assert_eq!(secrets.provider_keys["local"], "original");
    }

    #[test]
    fn reading_never_rewrites_old_config_and_first_save_preserves_backup() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let original = r#"{"aiConfigs":[{"apiKey":"legacy-secret"}],"batchSize":7}"#;
        fs::write(&path, original).unwrap();
        let manager = ConfigDraft::new(Some(path.clone())).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), original);
        assert!(manager.data().model_providers.is_empty());
        manager
            .transaction(|config| {
                config.system_prompt = Some("updated".into());
                Ok(())
            })
            .unwrap();
        assert_eq!(manager.data().batch_size, 7);
        assert!(
            fs::read_dir(dir.path())
                .unwrap()
                .filter_map(Result::ok)
                .any(|file| file
                    .file_name()
                    .to_string_lossy()
                    .contains("before-provider-models"))
        );
    }

    #[test]
    fn migration_rotation_and_clear_remove_legacy_secrets_and_preserve_settings() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let public = serde_json::json!({"batchSize":7,"apiKey":"old-flat-key","aiConfigs":[{
            "name":"keep", "api_key":"old-nested-key",
            "baseUrl":"https://user:old-url-pass@example.invalid/v1?api_key=old-query-key#old-fragment"
        }]});
        let suffix = uuid::Uuid::new_v4();
        let old_public = dir
            .path()
            .join(format!("config.before-provider-models.{suffix}.json"));
        let old_sidecar = dir.path().join(format!(
            "config.secrets.before-provider-models.{suffix}.json"
        ));
        let secrets = br#"{"provider_keys":{"local":"old-sidecar-key"}}"#;
        fs::write(&path, public.to_string()).unwrap();
        fs::write(&old_public, public.to_string()).unwrap();
        fs::write(&old_sidecar, secrets).unwrap();
        fs::write(dir.path().join("config.secrets.json"), secrets).unwrap();
        let unrelated = dir.path().join("other.before-provider-models.keep.json");
        fs::write(&unrelated, "user-owned").unwrap();
        let draft = ConfigDraft::new(Some(path.clone())).unwrap();
        for key in ["rotated-test-key", ""] {
            draft
                .transaction(|config| {
                    config.model_providers = vec![provider("local", key)];
                    Ok(())
                })
                .unwrap();
            assert_eq!(
                ConfigDraft::new(Some(path.clone()))
                    .unwrap()
                    .data()
                    .model_providers[0]
                    .api_key,
                key
            );
            assert!(!old_sidecar.exists());
            let mut public_backups = 0;
            for file in fs::read_dir(dir.path()).unwrap() {
                let file = file.unwrap();
                let text = fs::read_to_string(file.path()).unwrap();
                for old in [
                    "old-flat-key",
                    "old-nested-key",
                    "old-sidecar-key",
                    "old-url-pass",
                    "old-query-key",
                    "old-fragment",
                ] {
                    assert!(!text.contains(old));
                }
                if key.is_empty() {
                    assert!(!text.contains("rotated-test-key"));
                }
                if file
                    .file_name()
                    .to_string_lossy()
                    .starts_with("config.before-provider-models.")
                {
                    let backup: serde_json::Value = serde_json::from_str(&text).unwrap();
                    assert_eq!(
                        backup,
                        serde_json::json!({"batchSize":7,"aiConfigs":[{"name":"keep","baseUrl":"https://example.invalid/v1"}]})
                    );
                    public_backups += 1;
                }
            }
            assert_eq!(public_backups, 2);
        }
        assert_eq!(fs::read_to_string(unrelated).unwrap(), "user-owned");
    }

    #[test]
    fn legacy_http_profile_remains_readable_and_can_be_secured() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let mut old = provider("existing", "");
        old.base_url = "http://example.invalid/v1".into();
        let mut other = provider("other", "");
        other.base_url = "http://other.invalid/v1".into();
        let config = AppConfig {
            model_providers: vec![old, other],
            default_model: Some(ModelSelection {
                provider_id: "existing".into(),
                model_id: "model".into(),
            }),
            ..Default::default()
        };
        fs::write(&path, serde_json::to_vec(&config).unwrap()).unwrap();
        fs::write(
            dir.path().join("config.secrets.json"),
            br#"{"provider_keys":{"existing":"legacy-key","other":"second-key"}}"#,
        )
        .unwrap();
        let draft = ConfigDraft::new(Some(path.clone())).unwrap();
        assert!(draft.data().model_providers[0].resolve("model").is_err());
        assert!(
            draft
                .transaction(|config| {
                    config.default_model.as_mut().unwrap().provider_id = "other".into();
                    Ok(())
                })
                .is_err()
        );
        assert!(
            draft
                .transaction(|config| {
                    config.model_providers[1].api_key = "new-unsafe-key".into();
                    Ok(())
                })
                .is_err()
        );
        draft
            .transaction(|config| {
                config.batch_size = 4;
                Ok(())
            })
            .unwrap();
        draft
            .transaction(|config| {
                config.model_providers[0].base_url = "https://example.invalid/v1".into();
                Ok(())
            })
            .unwrap();
        assert_eq!(
            draft.data().model_providers[0]
                .resolve("model")
                .unwrap()
                .api_key,
            "legacy-key"
        );
        let reopened = ConfigDraft::new(Some(path)).unwrap();
        assert_eq!(reopened.data().model_providers[1].api_key, "second-key");
        assert!(reopened.data().model_providers[1].resolve("model").is_err());
        reopened
            .transaction(|config| {
                config.model_providers[1].api_key.clear();
                Ok(())
            })
            .unwrap();
        assert!(
            reopened.data().model_providers[1]
                .resolve("model")
                .unwrap()
                .api_key
                .is_empty()
        );
    }

    #[test]
    #[cfg(windows)]
    fn public_replace_failure_rolls_back_the_written_credentials() {
        use std::os::windows::fs::OpenOptionsExt;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let manager = ConfigDraft::new(Some(path.clone())).unwrap();
        manager
            .transaction(|config| {
                config.model_providers = vec![provider("local", "original")];
                Ok(())
            })
            .unwrap();
        let public = fs::read(&path).unwrap();
        let secrets = fs::read(&*manager.secrets_path).unwrap();
        // FILE_SHARE_READ allows the baseline check but denies replacement of config.json.
        let reader = fs::File::options()
            .read(true)
            .share_mode(1)
            .open(&path)
            .unwrap();
        let change = |config: &mut AppConfig| {
            config.model_providers[0].api_key = "changed".into();
            Ok(())
        };
        let error = manager.transaction(change).unwrap_err();
        assert!(error.to_string().contains("保存配置失败"), "{error}");
        assert_eq!(fs::read(&path).unwrap(), public);
        assert_eq!(fs::read(&*manager.secrets_path).unwrap(), secrets);
        assert_eq!(manager.data().model_providers[0].api_key, "original");
        drop(reader);
        manager.transaction(change).unwrap();
    }

    #[test]
    fn stale_instances_cannot_overwrite_settings_or_credentials() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let open = || ConfigDraft::new(Some(path.clone())).unwrap();
        let first = open();
        let stale = open();
        first
            .transaction(|config| {
                config.batch_size = 23;
                config.model_providers = vec![provider("local", "original")];
                Ok(())
            })
            .unwrap();
        assert!(
            stale
                .transaction(|config| {
                    config.timeout_seconds = 52;
                    Ok(())
                })
                .is_err()
        );
        assert_eq!(open().data().batch_size, 23);
        let secrets = dir.path().join("config.secrets.json");
        fs::write(&secrets, r#"{"provider_keys":{"local":"external"}}"#).unwrap();
        assert!(first.transaction(|_| Ok(())).is_err());
        assert_eq!(open().data().model_providers[0].api_key, "external");
    }

    #[test]
    fn failed_transaction_keeps_memory_and_disk_unchanged() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("config.json");
        let manager = ConfigDraft::new(Some(path.clone())).unwrap();
        manager
            .transaction(|config| {
                config.batch_size = 4;
                Ok(())
            })
            .unwrap();
        let saved = fs::read(&path).unwrap();
        assert!(
            manager
                .transaction(|config| {
                    config.batch_size = 8;
                    Err(AppError::validation("rejected"))
                })
                .is_err()
        );
        assert_eq!(manager.data().batch_size, 4);
        assert_eq!(manager.data().config_version, 1);
        assert_eq!(fs::read(&path).unwrap(), saved);
    }
}
