//! Provider response decoding and translation validation.

use super::batch_progress_channel::TranslationInput;
use super::model_config::ModelApi;
use super::structural_validator::{protected_text_ranges, validate_input_structure};
use super::term_library::TermGuidance;
use crate::error::AppError;
use serde::Deserialize;

#[derive(Deserialize)]
pub(super) struct ChatResponse {
    pub(super) content: String,
    pub(super) usage: Option<Usage>,
    pub(super) incomplete: bool,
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
    // An HTTP 200 can contain partial text. Only reject explicit failure
    // metadata: compatible endpoints do not always report a stop reason.
    let incomplete = match api {
        ModelApi::OpenaiCompletions => matches!(
            value["choices"][0]["finish_reason"].as_str(),
            Some("length" | "content_filter")
        ),
        ModelApi::OpenaiResponses => matches!(
            value["status"].as_str(),
            Some("incomplete" | "failed" | "cancelled")
        ),
        ModelApi::AnthropicMessages => matches!(
            value["stop_reason"].as_str(),
            Some("max_tokens" | "model_context_window_exceeded" | "refusal")
        ),
    };
    Ok(ChatResponse {
        content,
        usage,
        incomplete,
    })
}

pub(super) fn validate_response_content(
    content: String,
    incomplete: bool,
) -> Result<String, AppError> {
    if incomplete {
        Err(AppError::translation(
            "模型响应未完成，未采用不完整译文",
            false,
        ))
    } else if content.trim().is_empty() {
        Err(AppError::translation("AI响应为空", false))
    } else {
        Ok(content)
    }
}

pub(super) struct BatchValidationFailure {
    pub(super) error: AppError,
    pub(super) request_index: Option<usize>,
}

pub(super) fn validate_batch_response<'a>(
    response: &str,
    inputs: impl ExactSizeIterator<Item = (&'a TranslationInput, &'a TermGuidance)>,
) -> Result<Vec<String>, BatchValidationFailure> {
    let translations =
        parse_translations(response, inputs.len()).map_err(|error| BatchValidationFailure {
            error,
            request_index: None,
        })?;
    for (request_index, ((input, guidance), translation)) in inputs.zip(&translations).enumerate() {
        validate_phrase_rules(input, translation, guidance)
            .and_then(|()| {
                validate_input_structure(&input.text, input.context.as_deref(), translation)
            })
            .map_err(|error| BatchValidationFailure {
                error,
                request_index: Some(request_index),
            })?;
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
    // An untagged struct variant accepts JSON objects only. A plain serde struct
    // would also accept a positional tuple such as [1, "text"].
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Reply {
        Entry { id: usize, translation: String },
    }
    let replies: Vec<Reply> = serde_json::from_str(json)
        .map_err(|_| AppError::parse("AI响应必须为含 id 和 translation 的对象数组（批内 ID）"))?;
    let mut ordered = vec![None; expected];
    for Reply::Entry { id, translation } in replies {
        let slot = id
            .checked_sub(1)
            .and_then(|i| ordered.get_mut(i))
            .ok_or_else(|| AppError::parse(format!("未知的批内 ID {id}")))?;
        if slot.is_some() {
            return Err(AppError::parse(format!("重复的批内 ID {id}")));
        }
        if translation.trim().is_empty() {
            return Err(AppError::parse(format!("批内 ID {id} 的译文为空")));
        }
        *slot = Some(translation);
    }
    ordered
        .into_iter()
        .enumerate()
        .map(|(i, text)| {
            text.ok_or_else(|| AppError::parse(format!("翻译数量不匹配：缺少批内 ID {}", i + 1)))
        })
        .collect()
}

pub(super) fn validate_phrase_rules(
    input: &TranslationInput,
    translation: &str,
    guidance: &TermGuidance,
) -> Result<(), AppError> {
    if guidance.rules.is_empty() {
        return Ok(());
    }
    let protected = protected_text_ranges(translation);
    for rule in &guidance.rules {
        let obeys_rule = if rule.source == input.text {
            translation == rule.translation
        } else {
            translation
                .match_indices(&rule.translation)
                .any(|(start, matched)| {
                    !protected
                        .iter()
                        .any(|range| range.start <= start && start + matched.len() <= range.end)
                })
        };
        if !obeys_rule {
            return Err(AppError::translation(
                format!("AI译文未遵守术语规则: {}", rule.source),
                false,
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::parse_translations;

    #[test]
    fn reply_requires_an_object_with_one_integer_id() {
        for invalid in [
            r#"[[1,"a"]]"#,
            r#"[{"id":1,"id":2,"translation":"a"}]"#,
            r#"[{"id":1.5,"translation":"a"}]"#,
            r#"[{"id":0,"translation":"a"}]"#,
        ] {
            assert!(parse_translations(invalid, 1).is_err());
        }
    }
}
