//! AI L10n Studio - Backend Library
//!
//! 本地化文件翻译工具的后端库，提供：
//! - 本地化文件解析和生成
//! - AI 翻译引擎（支持多供应商）
//! - 翻译记忆库和术语库管理
//! - 配置管理和持久化

#[macro_use]
pub mod utils;

pub mod commands;
pub mod error;
pub mod formats;
pub mod services;

use commands::*;
use tauri::Manager;

/// ts-rs calls this before exporting each type, including from a standalone test binary.
#[cfg(feature = "ts-rs")]
#[allow(clippy::expect_used)]
fn ts_export_dir() -> &'static str {
    static DIRECTORY: std::sync::LazyLock<String> = std::sync::LazyLock::new(|| {
        let mut path = dunce::canonicalize(concat!(env!("CARGO_MANIFEST_DIR"), "/.."))
            .expect("cannot resolve the bindings repository");
        for part in ["src", "types", "generated"] {
            path.push(part);
            std::fs::create_dir_all(&path).expect("cannot create the bindings directory");
            assert_eq!(
                dunce::canonicalize(&path).expect("cannot resolve bindings path"),
                path,
                "bindings must stay in the repository's src/types/generated directory"
            );
        }
        format!("{}/", path.display())
    });
    &DIRECTORY
}

/// Start the desktop app using the same backend modules as the library and tests.
#[allow(clippy::expect_used)]
pub fn run() {
    // 初始化性能监控 (仅当启用 console feature 时)
    #[cfg(feature = "console")]
    {
        console_subscriber::init();
        ::log::info!("Tokio console 监控已启用");
    }

    let builder = tauri::Builder::default();
    let context = tauri::generate_context!();
    #[cfg(windows)]
    let (builder, context) = {
        let mut context = context;
        // The per-user EXE can restart silently. MSI must still be able to request UAC.
        if matches!(
            tauri::utils::platform::bundle_type(),
            Some(tauri::utils::config::BundleType::Nsis)
        ) && let Some(config) = context.config_mut().plugins.0.get_mut("updater")
        {
            config["windows"]["installMode"] = "quiet".into();
        }
        for window in &mut context.config_mut().app.windows {
            if window.label == "main" {
                window.decorations = false;
                window.transparent = true;
            }
        }
        (
            builder.plugin(tauri_plugin_window_integration::init()),
            context,
        )
    };
    builder
        .setup(|_| {
            tauri::async_runtime::block_on(utils::init::init_app())?;
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() == "main" && matches!(event, tauri::WindowEvent::Destroyed) {
                window.app_handle().exit(0);
            }
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_store::Builder::new().build()) // Tauri 2.x: Store Plugin
        .plugin(tauri_plugin_notification::init()) // Tauri 2.x: Notification Plugin
        .invoke_handler(tauri::generate_handler![
            workspace::parse_po_file,
            workspace::parse_localization_file,
            translate_batch_with_channel, // Tauri 2.x: Channel API (统一翻译入口)
            translation_library::get_translation_memory,
            translation_library::get_builtin_phrases,
            translation_library::merge_builtin_phrases,
            translation_library::save_translation_memory,
            translation_library::confirm_translations,
            workspace::save_po_file,
            workspace::save_localization_file,
            workspace::snapshot_localization_save_destination,
            workspace::get_app_config,
            workspace::update_app_config,
            get_app_logs,
            clear_app_logs,
            // 术语库相关
            translation_library::get_term_library,
            translation_library::add_term_to_library,
            translation_library::remove_term_from_library,
            translation_library::generate_style_summary,
            translation_library::should_update_style_summary,
            // AI 配置管理
            get_model_configuration,
            save_model_provider,
            remove_model_provider,
            set_default_model,
            test_model_provider,
            discover_provider_models,
            // 系统提示词管理 (Phase 3)
            get_system_prompt,
            update_system_prompt,
            reset_system_prompt,
            // 文件格式检测 (Phase 4)
            detect_file_format,
            get_file_metadata,
            // 语言检测 (Phase 5)
            detect_text_language,
            get_supported_langs,
            get_app_settings_path,
            get_update_target,
            open_release_page,
            restart_after_update,
            // Contextual Refine (Phase 7)
            contextual_refine,
            assist_single_entry,
            // 提示词日志
            get_prompt_logs,
            clear_prompt_logs,
            // AI 模型查询命令
            get_model_info,
            // 动态 AI 供应商 API (Phase 1 重构)
            get_all_providers,
            // 翻译任务取消
            cancel_translation,
        ])
        .run(context)
        .expect("error while running tauri application");
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod policy_tests {
    #[test]
    fn release_csp_reserves_local_dev_connections_for_hmr() {
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let security = &config["app"]["security"];
        let release = security["csp"].as_str().unwrap();
        let dev = security["devCsp"].as_str().unwrap();
        assert!(!release.contains("localhost:1420"));
        for origin in [
            "ws://localhost:1420",
            "http://localhost:1420",
            "https://localhost:1420",
        ] {
            assert!(
                dev.split(';')
                    .find(|rule| rule.trim_start().starts_with("connect-src "))
                    .unwrap()
                    .split_whitespace()
                    .any(|s| s == origin)
            );
        }
        for csp in [release, dev] {
            assert!(csp.contains("connect-src 'self' ipc: http://ipc.localhost"));
            assert!(csp.contains("script-src 'self'") && csp.contains("object-src 'none'"));
        }
    }

    #[cfg(feature = "ts-rs")]
    #[test]
    fn export_bindings_use_the_manifest_directory() {
        use crate::services::{
            entry_assist::EntryAssistRequest, po_parser::POEntry,
            translation_memory::TranslationMemory,
        };
        use ts_rs::TS;
        let expected = dunce::canonicalize(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/types/generated"
        ))
        .unwrap();
        for output in [
            POEntry::output_path(),
            EntryAssistRequest::output_path(),
            TranslationMemory::output_path(),
        ] {
            let output = output.unwrap();
            assert!(output.is_absolute());
            assert_eq!(
                dunce::canonicalize(output.parent().unwrap()).unwrap(),
                expected
            );
        }
    }
}
