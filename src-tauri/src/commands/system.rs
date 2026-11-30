use crate::utils::paths;

#[tauri::command]
pub fn get_app_settings_path() -> Result<String, crate::error::AppError> {
    Ok(paths::app_home_dir()?
        .join("app-settings.json")
        .to_string_lossy()
        .into_owned())
}
