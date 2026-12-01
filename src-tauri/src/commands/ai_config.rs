//! Provider profiles and their write-only credentials.
use crate::services::{
    ai::model_discovery::discover_models,
    model_config::{
        ModelConfiguration, ModelDefinition, ModelProviderProfile, ModelProviderSummary,
        ModelSelection,
    },
};
use crate::{
    error::AppError,
    services::{AITranslator, ConfigDraft},
};
use serde::{Deserialize, Serialize};
use std::time::Instant;
#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveModelProviderRequest {
    pub profile: ModelProviderProfile,
    /// None preserves the existing credential; an empty string explicitly clears it.
    pub api_key: Option<String>,
    #[serde(default)]
    pub default_model_id: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestModelProviderRequest {
    pub profile: ModelProviderProfile,
    pub api_key: Option<String>,
    pub model_id: String,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct TestConnectionResult {
    pub success: bool,
    pub message: String,
    #[cfg_attr(feature = "ts-rs", ts(type = "number | null"))]
    pub response_time_ms: Option<u64>,
}

#[tauri::command]
pub async fn get_model_configuration() -> Result<ModelConfiguration, AppError> {
    let manager = ConfigDraft::global().await;
    manager.ensure_loaded()?;
    let config = manager.data();
    Ok(ModelConfiguration {
        providers: config
            .model_providers
            .iter()
            .map(|profile| ModelProviderSummary {
                profile: profile.clone(),
                has_api_key: !profile.api_key.is_empty(),
            })
            .collect(),
        default_model: config.default_model.clone(),
    })
}

fn save_profile(
    config: &mut crate::services::AppConfig,
    request: SaveModelProviderRequest,
) -> Result<(), AppError> {
    let mut profile = request.profile;
    let default_model_id = request.default_model_id;
    let provider_id = profile.id.clone();
    if let Some(model_id) = &default_model_id {
        if !profile.models.iter().any(|model| model.id == *model_id) {
            return Err(AppError::config("默认模型不属于当前供应商"));
        }
    }
    profile.api_key = request.api_key.unwrap_or_else(|| {
        config
            .model_providers
            .iter()
            .find(|existing| existing.id == profile.id)
            .map(|existing| existing.api_key.clone())
            .unwrap_or_default()
    });
    profile.validate()?;
    if let Some(index) = config
        .model_providers
        .iter()
        .position(|existing| existing.id == profile.id)
    {
        config.model_providers[index] = profile;
    } else {
        config.model_providers.push(profile);
    }
    if let Some(model_id) = default_model_id {
        config.default_model = Some(ModelSelection {
            provider_id,
            model_id,
        });
    }
    if let Some(selected) = &config.default_model {
        if !config.model_providers.iter().any(|provider| {
            provider.id == selected.provider_id
                && provider
                    .models
                    .iter()
                    .any(|model| model.id == selected.model_id)
        }) {
            config.default_model = None;
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn save_model_provider(request: SaveModelProviderRequest) -> Result<(), AppError> {
    ConfigDraft::global()
        .await
        .transaction(|config| save_profile(config, request))
}

#[tauri::command]
pub async fn remove_model_provider(provider_id: String) -> Result<(), AppError> {
    ConfigDraft::global().await.transaction(|config| {
        let position = config
            .model_providers
            .iter()
            .position(|profile| profile.id == provider_id)
            .ok_or_else(|| AppError::config("供应商不存在"))?;
        config.model_providers.remove(position);
        if config
            .default_model
            .as_ref()
            .is_some_and(|selected| selected.provider_id == provider_id)
        {
            config.default_model = None;
        }
        Ok(())
    })
}

#[tauri::command]
pub async fn set_default_model(selection: Option<ModelSelection>) -> Result<(), AppError> {
    ConfigDraft::global().await.transaction(|config| {
        config.default_model = selection;
        Ok(())
    })
}

fn hydrate_credential(
    profile: &mut ModelProviderProfile,
    key: Option<String>,
    config: &crate::services::AppConfig,
) -> Result<(), AppError> {
    profile.api_key = if let Some(key) = key {
        key
    } else {
        let existing = config
            .model_providers
            .iter()
            .find(|item| item.id == profile.id);
        if let Some(existing) = existing {
            if !existing.api_key.is_empty() && !existing.same_endpoint(profile) {
                return Err(AppError::validation(
                    "使用新的 API 地址、协议或代理前，请输入凭据或先保存供应商",
                ));
            }
            existing.api_key.clone()
        } else {
            String::new()
        }
    };
    Ok(())
}

#[tauri::command]
pub async fn test_model_provider(
    request: TestModelProviderRequest,
) -> Result<TestConnectionResult, AppError> {
    let mut profile = request.profile;
    hydrate_credential(
        &mut profile,
        request.api_key,
        &ConfigDraft::global().await.data(),
    )?;
    let config = profile.resolve(&request.model_id)?;
    let mut translator =
        AITranslator::new_with_config(config, false, Some("Reply with OK."), Some("en".into()))?;
    let started = Instant::now();
    let result = translator
        .translate_with_custom_user_prompt("Reply with OK.".to_string())
        .await;
    Ok(TestConnectionResult {
        success: result.is_ok(),
        message: match result {
            Ok(_) => "连接成功".into(),
            Err(error) => error.to_string(),
        },
        response_time_ms: Some(started.elapsed().as_millis() as u64),
    })
}

#[tauri::command]
pub async fn discover_provider_models(
    request: SaveModelProviderRequest,
) -> Result<Vec<ModelDefinition>, AppError> {
    let mut profile = request.profile;
    hydrate_credential(
        &mut profile,
        request.api_key,
        &ConfigDraft::global().await.data(),
    )?;
    profile.validate_endpoint()?;
    discover_models(&profile).await
}

#[tauri::command]
pub async fn get_system_prompt() -> Result<String, AppError> {
    Ok(ConfigDraft::global()
        .await
        .data()
        .system_prompt
        .clone()
        .unwrap_or_else(|| crate::services::ai_translator::DEFAULT_SYSTEM_PROMPT.to_string()))
}

#[tauri::command]
pub async fn update_system_prompt(prompt: String) -> Result<(), AppError> {
    ConfigDraft::global().await.transaction(|config| {
        config.system_prompt = if prompt.trim().is_empty() {
            None
        } else {
            Some(prompt)
        };
        Ok(())
    })
}

#[tauri::command]
pub async fn reset_system_prompt() -> Result<(), AppError> {
    ConfigDraft::global().await.transaction(|config| {
        config.system_prompt = None;
        Ok(())
    })
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::services::{AppConfig, model_config::ModelApi};
    use std::time::Duration;

    fn profile() -> ModelProviderProfile {
        ModelProviderProfile {
            id: "local".into(),
            display_name: "Local".into(),
            catalog_provider_id: None,
            api: ModelApi::OpenaiCompletions,
            base_url: "http://localhost:8080/v1".into(),
            models: vec![ModelDefinition {
                id: "one".into(),
                name: None,
                context_window: None,
                max_tokens: None,
            }],
            proxy: None,
            api_key: String::new(),
        }
    }

    #[test]
    fn credentialed_endpoints_validate_new_and_retained_keys_on_save() {
        let mut config = AppConfig::default();
        let mut edit = |url: &str, key: Option<&str>| {
            let mut p = profile();
            p.base_url = url.into();
            save_profile(
                &mut config,
                SaveModelProviderRequest {
                    profile: p,
                    api_key: key.map(str::to_string),
                    default_model_id: None,
                },
            )
        };
        for url in [
            "http://localhost:11434/v1",
            "http://127.0.0.1:11434/v1",
            "http://[::1]:11434/v1",
            "https://example.invalid/v1",
        ] {
            edit(url, Some("")).unwrap();
            edit(url, Some("fixture-key")).unwrap();
        }
        for url in [
            "http://example.invalid/v1",
            "http://localhost.example.invalid/v1",
        ] {
            assert!(edit(url, None).unwrap_err().to_string().contains("HTTPS"));
            assert!(
                edit(url, Some("replacement"))
                    .unwrap_err()
                    .to_string()
                    .contains("HTTPS")
            );
        }
        edit("http://example.invalid/v1", Some("")).unwrap();
        assert!(config.model_providers[0].api_key.is_empty());
    }

    #[test]
    fn edit_retains_key_and_invalidated_default_is_cleared() {
        let mut config = AppConfig::default();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: Some("secret".into()),
                default_model_id: None,
            },
        )
        .unwrap();
        config.default_model = Some(ModelSelection {
            provider_id: "local".into(),
            model_id: "one".into(),
        });
        let mut edited = profile();
        edited.models[0].id = "two".into();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: edited,
                api_key: None,
                default_model_id: None,
            },
        )
        .unwrap();
        assert_eq!(config.model_providers[0].api_key, "secret");
        assert!(config.default_model.is_none());
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: Some(String::new()),
                default_model_id: None,
            },
        )
        .unwrap();
        assert!(config.model_providers[0].api_key.is_empty());
    }

    #[test]
    fn tests_cannot_reuse_secret_on_unsaved_endpoint() {
        let mut config = AppConfig::default();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: Some("secret".into()),
                default_model_id: None,
            },
        )
        .unwrap();
        let mut changed = profile();
        changed.base_url = "https://different.example/v1".into();
        assert!(hydrate_credential(&mut changed, None, &config).is_err());
        hydrate_credential(&mut changed, Some("replacement".into()), &config).unwrap();
        assert_eq!(changed.api_key, "replacement");

        let mut redirected = profile();
        redirected.proxy = Some(crate::services::ai_translator::ProxyConfig {
            enabled: true,
            host: "127.0.0.1".into(),
            port: 8080,
        });
        assert!(hydrate_credential(&mut redirected, None, &config).is_err());
        hydrate_credential(&mut redirected, Some("replacement".into()), &config).unwrap();
        assert_eq!(redirected.api_key, "replacement");
    }

    #[test]
    fn save_can_select_default_model_atomically() {
        let mut config = AppConfig::default();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: None,
                default_model_id: Some("one".into()),
            },
        )
        .unwrap();
        assert_eq!(
            config.default_model,
            Some(ModelSelection {
                provider_id: "local".into(),
                model_id: "one".into()
            })
        );
    }

    #[test]
    fn ordinary_save_preserves_another_default() {
        let mut config = AppConfig::default();
        let mut other = profile();
        other.id = "other".into();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: other,
                api_key: None,
                default_model_id: Some("one".into()),
            },
        )
        .unwrap();
        save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: None,
                default_model_id: None,
            },
        )
        .unwrap();
        assert_eq!(
            config
                .default_model
                .as_ref()
                .map(|selection| &selection.provider_id),
            Some(&"other".to_string())
        );
    }

    #[test]
    fn invalid_default_is_rejected_without_mutating_config() {
        let mut config = AppConfig::default();
        let result = save_profile(
            &mut config,
            SaveModelProviderRequest {
                profile: profile(),
                api_key: Some("secret".into()),
                default_model_id: Some("missing".into()),
            },
        );
        assert!(result.is_err());
        assert!(config.model_providers.is_empty());
        assert!(config.default_model.is_none());
    }

    #[tokio::test]
    async fn builtin_discovery_requests_remote_models_with_a_saved_key() {
        use crate::services::ai::builtin_catalog::register_builtin_providers;
        use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

        register_builtin_providers().unwrap();
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let mut provider = profile();
        provider.catalog_provider_id = Some("deepseek".into());
        provider.base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        let config = AppConfig {
            model_providers: vec![ModelProviderProfile {
                api_key: "local-dummy-key".into(),
                ..provider.clone()
            }],
            ..AppConfig::default()
        };
        hydrate_credential(&mut provider, None, &config).unwrap();

        let server = async {
            let (stream, _) = listener.accept().await.unwrap();
            let mut stream = BufReader::new(stream);
            let mut request = String::new();
            loop {
                let mut line = String::new();
                assert!(stream.read_line(&mut line).await.unwrap() > 0);
                if line == "\r\n" {
                    break;
                }
                request.push_str(&line);
            }
            assert!(request.starts_with("GET /v1/models HTTP/1.1\r\n"));
            assert!(request.contains("authorization: Bearer local-dummy-key\r\n"));

            let body = r#"{"data":[{"id":"deepseek-flash","name":"Remote Flash","max_tokens":4096},{"id":"remote-only"}]}"#;
            let response = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            stream.write_all(response.as_bytes()).await.unwrap();
        };
        let (models, ()) = tokio::time::timeout(Duration::from_secs(5), async {
            tokio::join!(discover_models(&provider), server)
        })
        .await
        .unwrap();
        let models = models.unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "deepseek-flash");
        assert_eq!(models[0].name.as_deref(), Some("Remote Flash"));
        assert_eq!(models[0].context_window, Some(1048576));
        assert_eq!(models[0].max_tokens, Some(4096));
        assert_eq!(models[1].id, "remote-only");
        assert_eq!(models[1].context_window, None);
    }
}
