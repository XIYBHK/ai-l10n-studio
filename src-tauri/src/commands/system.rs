use crate::utils::paths;
use tauri::utils::config::BundleType;

// The portable ZIP is built from a patched binary too. Its marker takes priority.
fn update_target(portable: bool, bundle: Option<BundleType>) -> Option<&'static str> {
    if portable {
        return None;
    }
    match bundle? {
        BundleType::Nsis => Some("windows-x86_64"),
        BundleType::Msi => Some("windows-x86_64-msi"),
        BundleType::App if cfg!(target_arch = "aarch64") => Some("darwin-aarch64"),
        BundleType::App => Some("darwin-x86_64"),
        BundleType::Deb => Some("linux-x86_64"),
        _ => None,
    }
}

#[tauri::command]
pub fn get_update_target() -> Option<&'static str> {
    if cfg!(debug_assertions) {
        return None;
    }
    #[cfg(target_os = "macos")]
    {
        let exe = tauri::utils::platform::current_exe().ok()?;
        let macos = exe.parent()?;
        let contents = macos.parent()?;
        let bundle = contents.parent()?;
        if !macos.ends_with("Contents/MacOS")
            || !bundle.extension().is_some_and(|ext| ext == "app")
            || !contents.join("Info.plist").is_file()
            || bundle.starts_with("/Volumes")
            || !cfg!(any(target_arch = "x86_64", target_arch = "aarch64"))
        {
            return None;
        }
    }
    #[cfg(not(target_os = "macos"))]
    if !cfg!(target_arch = "x86_64") {
        return None;
    }
    #[cfg(target_os = "linux")]
    {
        // The upstream installer treats unowned binaries as AppImages. Only
        // offer an in-place DEB update when dpkg owns the executable.
        let exe = tauri::utils::platform::current_exe().ok()?;
        if !exe.starts_with("/usr")
            || !std::path::Path::new("/var/lib/dpkg").is_dir()
            || !std::path::Path::new("/etc/apt").is_dir()
            || !std::process::Command::new("dpkg")
                .arg("-S")
                .arg(exe)
                .output()
                .ok()?
                .status
                .success()
        {
            return None;
        }
    }
    update_target(
        *paths::PORTABLE_FLAG.get().unwrap_or(&true),
        tauri::utils::platform::bundle_type(),
    )
}

#[tauri::command]
pub fn open_release_page() -> Result<(), crate::error::AppError> {
    const URL: &str = "https://github.com/XIYBHK/ai-l10n-studio/releases/latest";
    #[cfg(windows)]
    let opener = "explorer.exe";
    #[cfg(target_os = "macos")]
    let opener = "open";
    #[cfg(target_os = "linux")]
    let opener = "xdg-open";
    std::process::Command::new(opener).arg(URL).spawn()?;
    Ok(())
}

#[tauri::command]
pub fn restart_after_update(app: tauri::AppHandle) {
    app.request_restart();
}

#[tauri::command]
pub fn get_app_settings_path() -> Result<String, crate::error::AppError> {
    Ok(paths::app_home_dir()?
        .join("app-settings.json")
        .to_string_lossy()
        .into_owned())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn update_channel_preserves_distribution() {
        assert_eq!(
            update_target(false, Some(BundleType::Nsis)),
            Some("windows-x86_64")
        );
        assert_eq!(
            update_target(false, Some(BundleType::Msi)),
            Some("windows-x86_64-msi")
        );
        assert_eq!(update_target(true, Some(BundleType::Nsis)), None);
        assert_eq!(update_target(true, Some(BundleType::Msi)), None);
        assert_eq!(update_target(false, None), None);
    }
}
