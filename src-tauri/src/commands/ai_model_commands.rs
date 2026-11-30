use crate::services::ai::provider::with_global_registry;
use crate::services::ai::{ModelInfo, ProviderInfo};

#[tauri::command]
pub fn get_model_info(provider_id: String, model_id: String) -> Result<Option<ModelInfo>, String> {
    with_global_registry(|registry| {
        registry
            .get_provider(&provider_id)
            .map(|provider| provider.get_model_info(&model_id))
            .ok_or_else(|| format!("未找到供应商: {}", provider_id))
    })
}

#[tauri::command]
pub fn get_all_providers() -> Result<Vec<ProviderInfo>, String> {
    Ok(with_global_registry(|registry| {
        registry.get_all_providers()
    }))
}

#[cfg(test)]
#[allow(clippy::unwrap_used, clippy::expect_used)]
mod tests {
    use super::*;
    use crate::services::ai::builtin_catalog::register_builtin_providers;

    #[tokio::test]
    async fn test_get_model_info() {
        register_builtin_providers().unwrap();

        let model = get_model_info("openai".to_string(), "gpt-4o-mini".to_string());
        assert!(model.is_ok());
        let model = model.unwrap();
        assert!(model.is_some());

        let model = model.unwrap();
        assert_eq!(model.id, "gpt-4o-mini");
        assert_eq!(model.provider, "OpenAI");
    }

    #[tokio::test]
    async fn test_nonexistent_model() {
        register_builtin_providers().unwrap();

        let model = get_model_info("openai".to_string(), "nonexistent-model".to_string());
        assert!(model.is_ok());
        let model = model.unwrap();
        assert!(model.is_none());
    }
}
