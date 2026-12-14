use crate::error::AppError;
use crate::formats::{self, UnifiedDocument};
use crate::services::ai_translator::MAX_BATCH_SIZE;
use crate::services::{ConfigDraft, PODocument, POParser};
use crate::utils::path_validator::SafePathValidator;
use serde_json::Value;

pub(super) async fn run_file_task<T, E>(
    task: impl FnOnce() -> Result<T, E> + Send + 'static,
) -> Result<T, E>
where
    T: Send + 'static,
    E: From<AppError> + Send + 'static,
{
    tokio::task::spawn_blocking(task)
        .await
        .map_err(|error| AppError::generic(format!("文件操作任务未能完成: {error}")))?
}

#[tauri::command]
pub async fn parse_po_file(file_path: String) -> Result<PODocument, String> {
    run_file_task(move || {
        let validator = SafePathValidator::new();
        let safe_path = validator
            .validate_file_path(&file_path)
            .map_err(|e| format!("路径验证失败: {}", e))?;

        let parser = POParser::new().map_err(|e| e.to_string())?;
        parser
            .parse_file(
                safe_path
                    .to_str()
                    .ok_or_else(|| "Invalid UTF-8 in file path".to_string())?,
            )
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn save_po_file(
    file_path: String,
    mut document: PODocument,
    destination_base: Option<formats::DiskBase>,
) -> Result<formats::DiskBase, String> {
    run_file_task(move || {
        let validator = SafePathValidator::new();
        let safe_path = validator
            .validate_output_path(&file_path)
            .map_err(|e| format!("路径验证失败: {}", e))?;
        document.disk_base = Some(formats::check_destination(
            &safe_path,
            document.disk_base,
            destination_base,
        )?);

        let parser = POParser::new().map_err(|e| e.to_string())?;
        parser
            .write_file(
                safe_path
                    .to_str()
                    .ok_or_else(|| "Invalid UTF-8 in file path".to_string())?,
                &document,
            )
            .map_err(|e| e.to_string())
    })
    .await
}

#[tauri::command]
pub async fn snapshot_localization_save_destination(
    file_path: String,
) -> Result<formats::DiskBase, String> {
    run_file_task(move || {
        let path = SafePathValidator::for_localization_files()
            .validate_output_path(&file_path)
            .map_err(|error| format!("路径验证失败: {error}"))?;
        formats::DiskBase::capture(&path).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn parse_localization_file(file_path: String) -> Result<UnifiedDocument, String> {
    run_file_task(move || {
        let safe_path = SafePathValidator::for_localization_files()
            .validate_file_path(&file_path)
            .map_err(|error| format!("路径验证失败: {error}"))?;
        formats::read_file(&safe_path).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn save_localization_file(
    file_path: String,
    mut document: UnifiedDocument,
    destination_base: Option<formats::DiskBase>,
) -> Result<formats::DiskBase, String> {
    run_file_task(move || {
        let safe_path = SafePathValidator::for_localization_files()
            .validate_output_path(&file_path)
            .map_err(|error| format!("路径验证失败: {error}"))?;
        document.document.disk_base = Some(formats::check_destination(
            &safe_path,
            document.document.disk_base,
            destination_base,
        )?);
        formats::write_file(&safe_path, &document).map_err(|error| error.to_string())
    })
    .await
}

#[tauri::command]
pub async fn get_app_config() -> Result<serde_json::Value, String> {
    let draft = ConfigDraft::global().await;
    draft.ensure_loaded().map_err(|error| error.to_string())?;
    let config = draft.data();
    serde_json::to_value(&**config).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn update_app_config(config: serde_json::Value) -> Result<(), String> {
    let patch = config;
    let allowed = [
        "useTranslationMemory",
        "logLevel",
        "batchSize",
        "timeoutSeconds",
        "logRetentionDays",
        "logMaxSize",
        "logMaxCount",
    ];
    let object = patch
        .as_object()
        .ok_or_else(|| "配置更新必须是对象".to_string())?;
    if object.keys().any(|key| !allowed.contains(&key.as_str())) {
        return Err("请使用供应商或提示词专用设置保存相应配置".into());
    }
    let manager = ConfigDraft::global().await;
    manager
        .transaction(|current| {
            let mut value = serde_json::to_value(&*current)?;
            merge_json(&mut value, patch);
            let mut updated: crate::services::AppConfig = serde_json::from_value(value)?;
            updated.model_providers = current.model_providers.clone();
            crate::utils::init::validate_log_settings(&updated)?;
            if !(1..=MAX_BATCH_SIZE).contains(&updated.batch_size) || updated.timeout_seconds == 0 {
                return Err(crate::error::AppError::validation(format!(
                    "批次必须为 1–{MAX_BATCH_SIZE}，超时必须大于 0"
                )));
            }
            *current = updated;
            Ok(())
        })
        .map_err(|error| error.to_string())?;
    crate::utils::init::apply_log_settings(&manager.data()).map_err(|error| error.to_string())
}

fn merge_json(target: &mut Value, patch: Value) {
    match (target, patch) {
        (Value::Object(target_map), Value::Object(patch_map)) => {
            for (key, value) in patch_map {
                merge_json(target_map.entry(key).or_insert(Value::Null), value);
            }
        }
        (target_value, patch_value) => {
            *target_value = patch_value;
        }
    }
}
