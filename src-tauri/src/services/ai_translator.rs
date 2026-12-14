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
use crate::services::structural_validator::validate_input_structure;
use crate::services::term_library::{TermGuidance, TermIndex, TermLibrary};
use crate::services::translation_memory::{
    TranslationMemory, UeLocationIndex, canonical_target_language,
};
use crate::services::translation_stats::{BatchStats, TokenStats};
use crate::utils::paths::get_translation_memory_path;
use indexmap::IndexMap;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::Arc;
use std::time::Duration;

pub use super::model_config::AIConfig;
#[cfg(test)]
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
    ts(export, export_to = crate::ts_export_dir())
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
    ue_locations: Option<UeLocationIndex>,
    terms: Option<TermIndex>,
    target_language: Option<String>,
    // Each Channel task owns its translator, including its fixed target, model and rules.
    // TranslationInput's raw context includes comments and the entire plural/format envelope.
    task_inputs: HashMap<TranslationInput, TaskInput>,
    pub batch_stats: BatchStats,
    #[cfg(test)]
    test_timeout: Option<u64>,
}

#[derive(Debug, Clone)]
enum TaskInput {
    Prepared(Arc<TermGuidance>),
    Verified(String),
}

#[derive(Debug, thiserror::Error)]
#[error("{error}")]
pub(crate) struct InputBatchFailure {
    pub(crate) error: AppError,
    pub(crate) indices: Vec<usize>,
}

impl From<AppError> for InputBatchFailure {
    fn from(error: AppError) -> Self {
        Self {
            error,
            indices: Vec::new(),
        }
    }
}

fn fill_rows(
    results: &mut [Option<TranslationItem>],
    indices: &[usize],
    translation: &str,
    first_source: TranslationSource,
) {
    for (position, &index) in indices.iter().enumerate() {
        let source = if first_source == TranslationSource::Ai && position > 0 {
            TranslationSource::Dedup
        } else {
            first_source
        };
        results[index] = Some(TranslationItem {
            index,
            translation: translation.to_owned(),
            source,
        });
    }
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
        let target_language = target_language.map(|lang| canonical_target_language(&lang));
        let terms = if term_path.exists() {
            Some(TermIndex::new(
                TermLibrary::load_from_file(term_path)?,
                target_language.as_deref().unwrap_or_default(),
            ))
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
            terms,
            token_stats: TokenStats::default(),
            tm: if use_tm {
                Some(TranslationMemory::new_from_file(
                    get_translation_memory_path(),
                )?)
            } else {
                None
            },
            ue_locations: None,
            target_language,
            task_inputs: HashMap::new(),
            batch_stats: BatchStats::default(),
            #[cfg(test)]
            test_timeout: None,
        })
    }

    /// Indexes refer to the original input, including duplicates and TM hits.
    pub(crate) async fn translate_inputs(
        &mut self,
        inputs: &[TranslationInput],
    ) -> Result<Vec<TranslationItem>, InputBatchFailure> {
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
        let mut groups: IndexMap<&TranslationInput, Vec<usize>> = IndexMap::new();
        for (index, input) in inputs.iter().enumerate() {
            groups.entry(input).or_default().push(index);
        }
        let mut pending = Vec::new();
        for (input, indices) in groups {
            let guidance = match self.task_inputs.get(input) {
                Some(TaskInput::Verified(translation)) => {
                    fill_rows(
                        &mut results,
                        &indices,
                        translation,
                        TranslationSource::Dedup,
                    );
                    self.batch_stats.deduplicated += indices.len();
                    continue;
                }
                Some(TaskInput::Prepared(guidance)) => Arc::clone(guidance),
                None => {
                    let guidance = Arc::new(self.guidance(input));
                    self.task_inputs
                        .insert(input.clone(), TaskInput::Prepared(Arc::clone(&guidance)));
                    guidance
                }
            };
            if let Some(translation) = self.tm.as_mut().and_then(|tm| {
                tm.lookup_for_translation(
                    input,
                    &target,
                    &mut self.ue_locations,
                    guidance.rules.is_empty(),
                    |candidate| validate_phrase_rules(input, candidate, &guidance).is_ok(),
                )
            }) {
                fill_rows(&mut results, &indices, &translation, TranslationSource::Tm);
                self.batch_stats.tm_hits += indices.len();
            } else {
                pending.push((input, guidance, indices));
            }
        }
        for chunk in pending.chunks(MAX_BATCH_SIZE) {
            let entries = chunk
                .iter()
                .map(|(input, guidance, _)| (*input, guidance.as_ref()));
            let prompt = prompt_builder::build_inputs_prompt(entries.clone(), &target);
            let response = self.request(prompt, "批量翻译").await?;
            let translations = validate_batch_response(&response, entries).map_err(|failure| {
                InputBatchFailure {
                    error: failure.error,
                    indices: failure
                        .request_index
                        .and_then(|index| chunk.get(index))
                        .map_or_else(Vec::new, |(_, _, indices)| indices.clone()),
                }
            })?;
            self.batch_stats.ai_translated += translations.len();
            for ((input, _, indices), translation) in chunk.iter().zip(translations) {
                fill_rows(&mut results, indices, &translation, TranslationSource::Ai);
                self.batch_stats.deduplicated += indices.len() - 1;
                self.task_inputs
                    .insert((*input).clone(), TaskInput::Verified(translation));
            }
        }
        results
            .into_iter()
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| AppError::translation("翻译结果不完整", false).into())
    }

    fn guidance(&self, input: &TranslationInput) -> TermGuidance {
        self.terms
            .as_ref()
            .map(|terms| terms.guidance(&input.text, input.context.as_deref()))
            .unwrap_or_default()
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
        let guidance = TermGuidance::default();
        let entries = inputs.iter().map(|input| (input, &guidance));
        let prompt = prompt_builder::build_inputs_prompt(entries.clone(), target);
        let response = self.request(prompt, "翻译请求").await?;
        validate_batch_response(&response, entries).map_err(|failure| failure.error)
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
        let guidance = self.guidance(&input);
        let prompt =
            prompt_builder::build_refinement_prompt(&input, &target, &user_prompt, &guidance);
        let translation = self.request(prompt, "重新翻译").await?;
        validate_phrase_rules(&input, &translation, &guidance)?;
        validate_input_structure(&input.text, input.context.as_deref(), &translation)?;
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
                match validate_response_content(response.content, response.incomplete) {
                    Ok(content) => {
                        crate::services::update_prompt_response(&id, content.clone());
                        Ok(content)
                    }
                    Err(error) => {
                        crate::services::update_prompt_response(
                            &id,
                            self.client.error_summary(&error),
                        );
                        Err(error)
                    }
                }
            }
            Err(error) => {
                crate::services::update_prompt_response(&id, self.client.error_summary(&error));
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
        self.terms = Some(TermIndex::new(
            library,
            self.target_language.as_deref().unwrap_or_default(),
        ));
        self.task_inputs.clear();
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
            ue_locations: None,
            terms: None,
            target_language: target.map(canonical_target_language),
            task_inputs: HashMap::new(),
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
        use crate::services::ai::builtin_catalog::register_builtin_providers;
        use crate::services::model_config::{ModelApi, ModelDefinition, ModelProviderProfile};
        use crate::services::response_validator::parse_api_response;
        register_builtin_providers().unwrap();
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
