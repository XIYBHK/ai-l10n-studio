//! AI requests, structured translation, and context-aware translation memory.

use super::provider_client::{ChatRequest, ProviderClient};
use super::response_validator::{
    Usage, validate_batch_response, validate_phrase_rules, validate_response_content,
};
use crate::error::AppError;
use crate::services::batch_progress_channel::{
    TranslationInput, TranslationItem, TranslationSource,
};
use crate::services::config_draft::ConfigDraft;
use crate::services::prompt_builder;
use crate::services::term_library::TermLibrary;
use crate::services::translation_memory::{TranslationMemory, canonical_target_language};
use crate::services::translation_stats::{BatchStats, TokenStats};
use crate::utils::paths::get_translation_memory_path;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::time::Duration;

pub use super::model_config::AIConfig;
pub(crate) use super::response_validator::parse_translations;

#[cfg(feature = "ts-rs")]
use ts_rs::TS;

pub use crate::services::prompt_builder::DEFAULT_SYSTEM_PROMPT;

pub const MAX_BATCH_SIZE: usize = 25;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = "../../src/types/generated/")
)]
pub struct ProxyConfig {
    pub host: String,
    pub port: u16,
    pub enabled: bool,
}

#[derive(Debug, Clone)]
pub struct AITranslator {
    client: ProviderClient,
    model: String,
    provider_id: String,
    catalog_provider_id: Option<String>,
    system_prompt: String,
    token_stats: TokenStats,
    tm: Option<TranslationMemory>,
    term_library: Option<TermLibrary>,
    target_language: Option<String>,
    pub batch_stats: BatchStats,
    #[cfg(test)]
    test_timeout: Option<u64>,
}

impl AITranslator {
    pub fn new_with_config(
        config: AIConfig,
        use_tm: bool,
        custom_system_prompt: Option<&str>,
        target_language: Option<String>,
    ) -> Result<Self, AppError> {
        let builder = ProviderClient::builder(config.proxy.as_ref())?;
        let term_path = crate::utils::paths::get_term_library_path();
        let terms = if term_path.exists() {
            Some(TermLibrary::load_from_file(term_path)?)
        } else {
            None
        };
        Ok(Self {
            client: ProviderClient::new(
                builder,
                config.api_key,
                config.base_url,
                config.api,
                config.max_tokens,
            )?,
            model: config.model,
            provider_id: config.provider_id,
            catalog_provider_id: config.catalog_provider_id,
            system_prompt: prompt_builder::build_system_prompt(custom_system_prompt),
            term_library: terms,
            token_stats: TokenStats::default(),
            tm: if use_tm {
                Some(TranslationMemory::new_from_file(
                    get_translation_memory_path(),
                )?)
            } else {
                None
            },
            target_language: target_language.map(|lang| canonical_target_language(&lang)),
            batch_stats: BatchStats::default(),
            #[cfg(test)]
            test_timeout: None,
        })
    }

    /// Indexes refer to the original input, including duplicates and TM hits.
    pub async fn translate_inputs(
        &mut self,
        inputs: Vec<TranslationInput>,
    ) -> Result<Vec<TranslationItem>, AppError> {
        self.batch_stats.init(inputs.len());
        if inputs.is_empty() {
            return Ok(Vec::new());
        }
        let target = self
            .target_language
            .as_deref()
            .filter(|target| !target.is_empty())
            .ok_or_else(|| AppError::validation("翻译必须指定目标语言"))?
            .to_string();
        let mut results: Vec<Option<TranslationItem>> = (0..inputs.len()).map(|_| None).collect();
        let mut groups: HashMap<(String, Option<String>), Vec<usize>> = HashMap::new();
        let mut unique = Vec::new();
        for (index, input) in inputs.iter().enumerate() {
            let has_phrase_rules = self.term_library.as_ref().is_some_and(|library| {
                !library
                    .matching_terms(&input.text, input.context.as_deref(), &target)
                    .is_empty()
            });
            if let Some(translation) = self
                .tm
                .as_mut()
                .and_then(|tm| tm.get_translation(&input.text, input.context.as_deref(), &target))
                .filter(|_| !has_phrase_rules)
            {
                self.batch_stats.tm_hits += 1;
                results[index] = Some(TranslationItem {
                    index,
                    translation,
                    source: TranslationSource::Tm,
                });
            } else {
                let key = (input.text.clone(), input.context.clone());
                if !groups.contains_key(&key) {
                    unique.push(input.clone());
                }
                groups.entry(key).or_default().push(index);
            }
        }
        self.batch_stats.deduplicated = groups.values().map(|indices| indices.len() - 1).sum();
        for chunk in unique.chunks(MAX_BATCH_SIZE) {
            let prompt =
                prompt_builder::build_inputs_prompt(chunk, &target, self.term_library.as_ref());
            let response = self.request(prompt, "批量翻译").await?;
            let translations =
                validate_batch_response(&response, chunk, &target, self.term_library.as_ref())?;
            self.batch_stats.ai_translated += translations.len();
            for (input, translation) in chunk.iter().zip(translations) {
                let key = (input.text.clone(), input.context.clone());
                if let Some(indices) = groups.get(&key) {
                    for (position, &index) in indices.iter().enumerate() {
                        results[index] = Some(TranslationItem {
                            index,
                            translation: translation.clone(),
                            source: if position == 0 {
                                TranslationSource::Ai
                            } else {
                                TranslationSource::Dedup
                            },
                        });
                    }
                }
            }
        }
        results
            .into_iter()
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| AppError::translation("翻译结果不完整", false))
    }

    /// Connection tests deliberately bypass TM.
    pub async fn translate_with_ai(&mut self, texts: Vec<String>) -> Result<Vec<String>, AppError> {
        let target = self
            .target_language
            .as_deref()
            .filter(|lang| !lang.is_empty())
            .ok_or_else(|| AppError::validation("翻译必须指定目标语言"))?;
        let inputs: Vec<_> = texts
            .into_iter()
            .map(|text| TranslationInput {
                text,
                context: None,
            })
            .collect();
        let prompt = prompt_builder::build_inputs_prompt(&inputs, target, None);
        let response = self.request(prompt, "翻译请求").await?;
        parse_translations(&response, inputs.len())
    }

    pub async fn translate_with_custom_user_prompt(
        &mut self,
        user_prompt: String,
    ) -> Result<String, AppError> {
        self.request(user_prompt, "自定义请求").await
    }

    pub async fn translate_with_context_prompt(
        &mut self,
        input: TranslationInput,
        user_prompt: String,
    ) -> Result<String, AppError> {
        let target = self
            .target_language
            .as_deref()
            .filter(|language| !language.is_empty())
            .ok_or_else(|| AppError::validation("翻译必须指定目标语言"))?
            .to_string();
        let prompt = prompt_builder::build_refinement_prompt(
            &input,
            &target,
            &user_prompt,
            self.term_library.as_ref(),
        );
        let translation = self.request(prompt, "重新翻译").await?;
        validate_phrase_rules(
            self.term_library.as_ref(),
            std::slice::from_ref(&input),
            std::slice::from_ref(&translation),
            &target,
        )?;
        Ok(translation)
    }

    async fn request(&mut self, user_prompt: String, log_type: &str) -> Result<String, AppError> {
        #[cfg(test)]
        let timeout = match self.test_timeout {
            Some(timeout) => timeout,
            None => ConfigDraft::global().await.data().timeout_seconds,
        };
        #[cfg(not(test))]
        let timeout = ConfigDraft::global().await.data().timeout_seconds;
        if timeout == 0 {
            return Err(AppError::config("请求超时必须大于 0 秒"));
        }
        let request = ChatRequest::new(&self.model, &self.system_prompt, user_prompt);
        let id = crate::services::log_prompt(
            log_type,
            serde_json::to_string_pretty(&request)?,
            Some(serde_json::json!({"provider": self.provider_id, "model": self.model})),
        );
        let outcome = self
            .client
            .send_request(&request, Duration::from_secs(timeout))
            .await;
        match outcome {
            Ok(response) => {
                // A provider can charge for an empty final answer (for example, exhausted reasoning).
                // Account for its usage before validating the translated content.
                if let Some(usage) = response.usage {
                    self.record_usage(usage)?;
                } else {
                    self.token_stats.unpriced_requests += 1;
                }
                match validate_response_content(response.content) {
                    Ok(content) => {
                        crate::services::update_prompt_response(&id, content.clone());
                        Ok(content)
                    }
                    Err(error) => {
                        crate::services::update_prompt_response(&id, error.to_string());
                        Err(error)
                    }
                }
            }
            Err(error) => {
                crate::services::update_prompt_response(&id, error.to_string());
                Err(error)
            }
        }
    }

    fn record_usage(&mut self, usage: Usage) -> Result<(), AppError> {
        self.token_stats
            .update(usage.input_tokens, usage.output_tokens, usage.total_tokens);
        use crate::services::ai::{CostCalculator, provider::with_global_registry};
        if let Some(model) = with_global_registry(|registry| {
            self.catalog_provider_id
                .as_deref()
                .and_then(|provider_id| registry.get_provider(provider_id))
                .and_then(|provider| provider.get_model_info(&self.model))
        }) {
            self.token_stats.cost += CostCalculator::calculate_openai(
                &model,
                usage.input_tokens as usize,
                usage.output_tokens as usize,
                usage.cache_write_tokens as usize,
                usage.cache_read_tokens as usize,
            )
            .total_cost;
        } else {
            self.token_stats.unpriced_requests += 1;
        }
        Ok(())
    }

    pub fn get_token_stats(&self) -> &TokenStats {
        &self.token_stats
    }
    pub fn get_translation_memory(&self) -> Option<&TranslationMemory> {
        self.tm.as_ref()
    }
    #[cfg(test)]
    pub(crate) fn set_test_term_library(&mut self, library: TermLibrary) {
        self.term_library = Some(library);
    }
    #[cfg(test)]
    pub(crate) fn for_test(
        base_url: String,
        target: Option<&str>,
        tm: Option<TranslationMemory>,
    ) -> Self {
        Self::for_test_with_client(
            ProviderClient::for_test(base_url),
            "local-test".into(),
            target,
            tm,
        )
    }

    #[cfg(test)]
    pub(super) fn for_test_with_client(
        client: ProviderClient,
        model: String,
        target: Option<&str>,
        tm: Option<TranslationMemory>,
    ) -> Self {
        Self {
            client,
            model,
            provider_id: "local-test".into(),
            catalog_provider_id: Some("local-test".into()),
            system_prompt: DEFAULT_SYSTEM_PROMPT.into(),
            token_stats: TokenStats::default(),
            tm,
            term_library: None,
            target_language: target.map(canonical_target_language),
            batch_stats: BatchStats::default(),
            test_timeout: Some(30),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod cost_tests {
    use super::*;

    #[test]
    fn quick_deepseek_profile_resolves_catalog_and_prices_cached_usage() {
        use crate::services::ai::plugin_loader::PluginLoader;
        use crate::services::model_config::{ModelApi, ModelDefinition, ModelProviderProfile};
        use crate::services::response_validator::parse_api_response;
        let plugins = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../plugins");
        PluginLoader::new(plugins).load_all_plugins().unwrap();
        let mut profile = ModelProviderProfile {
            id: "quick-deepseek-test".into(),
            display_name: "My API".into(),
            catalog_provider_id: None,
            api: ModelApi::OpenaiCompletions,
            base_url: "https://api.deepseek.com/v1/".into(),
            models: vec![ModelDefinition {
                id: "deepseek-flash".into(),
                name: None,
                context_window: None,
                max_tokens: None,
            }],
            api_key: String::new(),
            proxy: None,
        };
        let config = profile.resolve("deepseek-flash").unwrap();
        assert_eq!(config.catalog_provider_id.as_deref(), Some("deepseek"));
        assert!(profile.catalog_provider_id.is_none());
        let mut translator = AITranslator::for_test("http://unused.invalid".into(), None, None);
        translator.model = config.model;
        translator.catalog_provider_id = config.catalog_provider_id;
        let usage = parse_api_response(ModelApi::OpenaiCompletions,
            r#"{"choices":[],"usage":{"prompt_tokens":1000,"completion_tokens":100,"prompt_cache_hit_tokens":500}}"#
        ).unwrap().usage.unwrap();
        translator.record_usage(usage).unwrap();
        assert_eq!(translator.token_stats.unpriced_requests, 0);
        assert_eq!(translator.token_stats.total_tokens, 1100);
        assert!((translator.token_stats.cost - 0.000273).abs() < 1e-12);
        profile.base_url = "https://third-party.invalid/v1".into();
        assert!(
            profile
                .resolve("deepseek-flash")
                .unwrap()
                .catalog_provider_id
                .is_none()
        );
    }
}
