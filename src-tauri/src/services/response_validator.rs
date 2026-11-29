//! Provider response decoding and translation validation.

use super::batch_progress_channel::TranslationInput;
use super::model_config::ModelApi;
use super::placeholder_validator::validate_placeholders;
use super::term_library::TermLibrary;
use crate::error::AppError;
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct ChatResponse {
    pub(super) content: String,
    pub(super) usage: Option<Usage>,
}

#[derive(Debug, Deserialize)]
pub(super) struct Usage {
    #[serde(alias = "input_tokens", alias = "prompt_tokens", default)]
    pub(super) input_tokens: u32,
    #[serde(alias = "output_tokens", alias = "completion_tokens", default)]
    pub(super) output_tokens: u32,
    #[serde(default)]
    pub(super) total_tokens: u32,
    #[serde(default)]
    pub(super) cache_read_tokens: u32,
    #[serde(default)]
    pub(super) cache_write_tokens: u32,
}

pub(super) fn parse_api_response(api: ModelApi, body: &str) -> Result<ChatResponse, AppError> {
    let value: serde_json::Value = serde_json::from_str(body)
        .map_err(|error| AppError::parse(format!("无法解析AI响应: {error}")))?;
    let content = match api {
        ModelApi::OpenaiCompletions => value["choices"][0]["message"]["content"]
            .as_str()
            .unwrap_or_default()
            .to_string(),
        ModelApi::OpenaiResponses => value["output"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["type"].as_str() == Some("message"))
            .flat_map(|item| item["content"].as_array().into_iter().flatten())
            .filter(|item| item["type"].as_str() == Some("output_text"))
            .filter_map(|item| item["text"].as_str())
            .collect::<Vec<_>>()
            .join(""),
        ModelApi::AnthropicMessages => value["content"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|item| item["type"].as_str() == Some("text"))
            .filter_map(|item| item["text"].as_str())
            .collect::<Vec<_>>()
            .join(""),
    };
    let usage = value.get("usage").and_then(|usage| {
        let mut input = usage["input_tokens"]
            .as_u64()
            .or_else(|| usage["prompt_tokens"].as_u64())? as u32;
        let output = usage["output_tokens"]
            .as_u64()
            .or_else(|| usage["completion_tokens"].as_u64())? as u32;
        let cache_read = usage["prompt_cache_hit_tokens"]
            .as_u64()
            .or_else(|| usage["prompt_tokens_details"]["cached_tokens"].as_u64())
            .or_else(|| usage["input_tokens_details"]["cached_tokens"].as_u64())
            .or_else(|| usage["cache_read_input_tokens"].as_u64())
            .unwrap_or(0) as u32;
        let cache_write = usage["cache_creation_input_tokens"].as_u64().unwrap_or(0) as u32;
        let anthropic_cache_read = usage["cache_read_input_tokens"].as_u64().unwrap_or(0) as u32;
        if api == ModelApi::AnthropicMessages {
            input = input
                .saturating_add(anthropic_cache_read)
                .saturating_add(cache_write);
        }
        Some(Usage {
            input_tokens: input,
            output_tokens: output,
            total_tokens: usage["total_tokens"]
                .as_u64()
                .unwrap_or(input.saturating_add(output) as u64) as u32,
            cache_read_tokens: cache_read.min(input),
            cache_write_tokens: cache_write.min(input.saturating_sub(cache_read)),
        })
    });
    Ok(ChatResponse { content, usage })
}

pub(super) fn validate_response_content(content: String) -> Result<String, AppError> {
    if content.trim().is_empty() {
        Err(AppError::translation("AI响应为空", false))
    } else {
        Ok(content)
    }
}

pub(super) fn validate_batch_response(
    response: &str,
    inputs: &[TranslationInput],
    target: &str,
    term_library: Option<&TermLibrary>,
) -> Result<Vec<String>, AppError> {
    let translations = parse_translations(response, inputs.len())?;
    validate_phrase_rules(term_library, inputs, &translations, target)?;
    for (input, translation) in inputs.iter().zip(&translations) {
        validate_placeholders(&input.text, translation)?;
    }
    Ok(translations)
}

pub(crate) fn parse_translations(response: &str, expected: usize) -> Result<Vec<String>, AppError> {
    let response = response.trim();
    let json = if let Some(fenced) = response.strip_prefix("```") {
        let (label, body) = fenced
            .split_once('\n')
            .ok_or_else(|| AppError::parse("AI响应的JSON代码块无效"))?;
        if !matches!(label.trim(), "" | "json") {
            return Err(AppError::parse("AI响应必须为JSON代码块"));
        }
        body.strip_suffix("```")
            .map(str::trim)
            .ok_or_else(|| AppError::parse("AI响应的JSON代码块未闭合"))?
    } else {
        response
    };
    let translations: Vec<String> = serde_json::from_str(json)
        .map_err(|error| AppError::parse(format!("AI响应必须为JSON字符串数组: {error}")))?;
    if translations.len() != expected {
        return Err(AppError::parse(format!(
            "翻译数量不匹配: 请求 {expected} 条，返回 {} 条",
            translations.len()
        )));
    }
    if translations.iter().any(|text| text.trim().is_empty()) {
        return Err(AppError::parse("AI响应包含空翻译"));
    }
    Ok(translations)
}

pub(super) fn validate_phrase_rules(
    term_library: Option<&TermLibrary>,
    inputs: &[TranslationInput],
    translations: &[String],
    target: &str,
) -> Result<(), AppError> {
    if let Some(library) = term_library {
        for (input, translation) in inputs.iter().zip(translations) {
            for rule in library.matching_terms(&input.text, input.context.as_deref(), target) {
                let obeys_rule = if rule.source == input.text {
                    *translation == rule.user_translation
                } else {
                    translation.contains(&rule.user_translation)
                };
                if !obeys_rule {
                    return Err(AppError::translation(
                        format!("AI译文未遵守术语规则: {}", rule.source),
                        false,
                    ));
                }
            }
        }
    }
    Ok(())
}
