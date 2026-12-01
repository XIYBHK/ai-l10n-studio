use super::workspace::run_file_task;
use crate::services::file_format::{FileFormat, FileMetadata};

#[tauri::command]
pub async fn detect_file_format(file_path: String) -> Result<FileFormat, String> {
    run_file_task(move || {
        crate::services::file_format::detect_file_format(&file_path)
            .inspect(|format| {
                crate::app_log!("[文件格式] {} → {:?}", file_path, format);
            })
            .map_err(|e| {
                let error_msg = format!("检测文件格式失败: {}", e);
                crate::app_log!(" {}", error_msg);
                error_msg
            })
    })
    .await
}

#[tauri::command]
pub async fn get_file_metadata(file_path: String) -> Result<FileMetadata, String> {
    run_file_task(move || {
        crate::services::file_format::get_file_metadata(&file_path).map_err(|e| {
            let error_msg = format!("获取文件元数据失败: {}", e);
            crate::app_log!(" {}", error_msg);
            error_msg
        })
    })
    .await
}
