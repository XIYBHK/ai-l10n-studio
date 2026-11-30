use crate::services::language_detector::{LanguageInfo, detect_language, get_supported_languages};

#[tauri::command]
pub fn detect_text_language(text: String) -> Result<LanguageInfo, String> {
    detect_language(&text).map(|lang| lang.into()).map_err(|e| {
        let error_msg = format!("检测语言失败: {}", e);
        crate::app_log!(" {}", error_msg);
        error_msg
    })
}

#[tauri::command]
pub fn get_supported_langs() -> Result<Vec<LanguageInfo>, String> {
    Ok(get_supported_languages())
}
