//! Provider HTTP requests and retry policy.

use super::ai_translator::ProxyConfig;
use super::model_config::{ModelApi, validate_provider_url};
use super::response_validator::{ChatResponse, parse_api_response};
use crate::error::AppError;
use reqwest::{Client, ClientBuilder, StatusCode, header::HeaderMap};
use serde::{Deserialize, Serialize};
use std::time::Duration;
use tokio::time::Instant;

const MAX_RATE_LIMIT_WAIT: Duration = Duration::from_secs(60);

/// The request ID is the only upstream text admitted into an error or prompt history.
pub(crate) fn provider_http_summary(status: StatusCode, headers: &HeaderMap, key: &str) -> String {
    let category = match status.as_u16() {
        400 => "请求参数无效",
        401 => "鉴权失败",
        403 => "无访问权限",
        429 => "请求受限",
        500..=599 => "上游服务错误",
        300..=399 => "不接受重定向",
        200..=299 => "响应格式无效",
        _ => "上游拒绝请求",
    };
    let mut summary = format!("HTTP {} · {category}", status.as_u16());
    if let Some(id) = ["x-request-id", "request-id"].iter().find_map(|name| {
        let id = headers.get(*name)?.to_str().ok()?;
        (!id.is_empty()
            && id
                .bytes()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b'.' | b':'))
            && !id.to_ascii_lowercase().contains("bearer")
            && super::prompt_logger::redact_diagnostic(id, key) == id)
            .then_some(id)
    }) {
        summary.push_str(" · request-id=");
        summary.push_str(&preview(id, 128));
    }
    summary
}

fn retry_after(value: &str, now: chrono::DateTime<chrono::Utc>) -> Option<Duration> {
    use chrono::{Datelike, NaiveDateTime};
    let value = value.trim();
    if !value.is_empty() && value.bytes().all(|c| c.is_ascii_digit()) {
        // Even an overflowing decimal is a valid, over-budget delay.
        return Some(Duration::from_secs(value.parse().unwrap_or(u64::MAX)));
    }
    let exact_date = |text: &str, format: &str| {
        let date = NaiveDateTime::parse_from_str(text, format).ok()?;
        (date.format(format).to_string() == text).then_some(date)
    };
    let date = exact_date(value, "%a, %d %b %Y %T GMT")
        .or_else(|| exact_date(value, "%a %b %e %T %Y"))
        .or_else(|| {
            // RFC 850 uses a two-digit year. Resolve it before checking the weekday.
            let (weekday, rest) = value.split_once(", ")?;
            let (day_month, year_and_time) = rest.rsplit_once('-')?;
            let (yy, time) = year_and_time.split_once(' ')?;
            if yy.len() != 2 || !yy.bytes().all(|c| c.is_ascii_digit()) {
                return None;
            }
            let limit = now
                .checked_add_months(chrono::Months::new(600))?
                .naive_utc();
            let year = limit.year() - (limit.year() - yy.parse::<i32>().ok()?).rem_euclid(100);
            let parse = |y| exact_date(&format!("{day_month}-{y} {time}"), "%d-%b-%Y %T GMT");
            let date = match parse(year) {
                Some(date) if date <= limit => date,
                _ => parse(year - 100)?,
            };
            (date.format("%A").to_string() == weekday).then_some(date)
        })?;
    (date.and_utc() - now).to_std().ok()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
struct ChatMessage {
    role: String,
    content: String,
}

#[derive(Serialize)]
pub(super) struct ChatRequest {
    model: String,
    messages: Vec<ChatMessage>,
    temperature: f32,
}

impl ChatRequest {
    pub(super) fn new(model: &str, system_prompt: &str, user_prompt: String) -> Self {
        Self {
            model: model.to_string(),
            messages: vec![
                ChatMessage {
                    role: "system".into(),
                    content: system_prompt.to_string(),
                },
                ChatMessage {
                    role: "user".into(),
                    content: user_prompt,
                },
            ],
            temperature: 1.0,
        }
    }
}

#[derive(Debug, Clone)]
pub(super) struct ProviderClient {
    client: Client,
    api_key: String,
    base_url: String,
    api: ModelApi,
    max_tokens: Option<u32>,
}

impl ProviderClient {
    /// An authenticated cleartext endpoint is necessarily local and must be reached directly.
    pub(super) fn http_client(
        builder: ClientBuilder,
        url: &str,
        key: &str,
    ) -> Result<Client, AppError> {
        let endpoint = validate_provider_url(url, key)?;
        let builder = if endpoint.scheme() == "http" && !key.is_empty() {
            builder.no_proxy()
        } else {
            builder
        };
        Ok(builder.build()?)
    }

    pub(super) fn error_summary(&self, error: &AppError) -> String {
        super::prompt_logger::redact_diagnostic(&error.to_string(), &self.api_key).into_owned()
    }

    pub(super) fn builder(proxy: Option<&ProxyConfig>) -> Result<ClientBuilder, AppError> {
        let mut builder = Client::builder()
            .no_proxy()
            .redirect(reqwest::redirect::Policy::none());
        if let Some(proxy) = proxy.filter(|proxy| proxy.enabled) {
            builder = builder.proxy(reqwest::Proxy::all(format!(
                "http://{}:{}",
                proxy.host, proxy.port
            ))?);
        }
        Ok(builder)
    }

    pub(super) fn new(
        builder: ClientBuilder,
        api_key: String,
        base_url: String,
        api: ModelApi,
        max_tokens: Option<u32>,
    ) -> Result<Self, AppError> {
        Ok(Self {
            client: Self::http_client(builder, &base_url, &api_key)?,
            api_key,
            base_url: base_url.trim_end_matches('/').to_string(),
            api,
            max_tokens,
        })
    }

    /// Dropping this future cancels the request, response body read, or retry sleep.
    pub(super) async fn send_request(
        &self,
        request: &ChatRequest,
        timeout: Duration,
    ) -> Result<ChatResponse, AppError> {
        validate_provider_url(&self.base_url, &self.api_key)?;
        let started = Instant::now();
        let mut limited = false;
        for attempt in 0..3 {
            let mut server_delay = None;
            let attempt_timeout = if limited {
                timeout.saturating_sub(started.elapsed())
            } else {
                timeout
            };
            if limited && attempt_timeout.is_zero() {
                return Err(AppError::translation(
                    "HTTP 429 · 限流重试时间预算已耗尽",
                    false,
                ));
            }
            let outcome = async {
                let (url, mut body) = match self.api {
                    ModelApi::OpenaiCompletions => {
                        let mut body = serde_json::to_value(request)?;
                        if let Some(limit) = self.max_tokens { body["max_tokens"] = limit.into(); }
                        (format!("{}/chat/completions", self.base_url), body)
                    },
                    ModelApi::OpenaiResponses => (
                        format!("{}/responses", self.base_url),
                        serde_json::json!({
                            "model": request.model,
                            "instructions": request.messages.iter().find(|m| m.role == "system").map(|m| m.content.clone()).unwrap_or_default(),
                            "input": request.messages.iter().filter(|m| m.role != "system").collect::<Vec<_>>(),
                            "max_output_tokens": self.max_tokens,
                        }),
                    ),
                    ModelApi::AnthropicMessages => (
                        format!("{}/messages", self.base_url),
                        serde_json::json!({
                            "model": request.model,
                            "system": request.messages.iter().find(|m| m.role == "system").map(|m| m.content.clone()).unwrap_or_default(),
                            "messages": request.messages.iter().filter(|m| m.role != "system").collect::<Vec<_>>(),
                            "max_tokens": self.max_tokens.unwrap_or(4096),
                        }),
                    ),
                };
                if self.api == ModelApi::OpenaiResponses && self.max_tokens.is_none() {
                    if let Some(object) = body.as_object_mut() { object.remove("max_output_tokens"); }
                }
                let mut builder = self.client.post(url).timeout(attempt_timeout);
                builder = match self.api {
                    ModelApi::AnthropicMessages => builder.bearer_auth(&self.api_key).header("x-api-key", &self.api_key).header("anthropic-version", "2023-06-01"),
                    _ if !self.api_key.is_empty() => builder.bearer_auth(&self.api_key),
                    _ => builder,
                };
                let response = builder.json(&body).send().await.map_err(reqwest::Error::without_url)?;
                let status = response.status();
                if !status.is_success() {
                    if status == StatusCode::TOO_MANY_REQUESTS {
                        limited = true;
                        server_delay = response.headers().get(reqwest::header::RETRY_AFTER)
                            .and_then(|v| v.to_str().ok()).and_then(|v| retry_after(v, chrono::Utc::now()));
                    }
                    return Err(AppError::translation(
                        provider_http_summary(status, response.headers(), &self.api_key),
                        status == StatusCode::TOO_MANY_REQUESTS || status.is_server_error(),
                    ));
                }
                let body = response.text().await.map_err(reqwest::Error::without_url)?;
                parse_api_response(self.api, &body)
                    .map_err(|_| AppError::parse(format!("HTTP {} · 响应格式无效", status.as_u16())))
            }
            .await;
            match outcome {
                Err(error) if error.is_retryable() && attempt < 2 => {
                    let delay = server_delay.unwrap_or(Duration::from_secs(1 << attempt));
                    if limited
                        && (delay >= timeout.saturating_sub(started.elapsed())
                            || delay > MAX_RATE_LIMIT_WAIT)
                    {
                        let summary = match error {
                            AppError::Translation { msg, .. } => msg,
                            error => error.to_string(),
                        };
                        return Err(AppError::translation(
                            format!("{summary} · 超出限流重试等待预算"),
                            false,
                        ));
                    }
                    tokio::time::sleep(delay).await
                }
                result => return result,
            }
        }
        Err(AppError::translation("翻译请求重试耗尽", false))
    }

    #[cfg(test)]
    pub(super) fn for_test(base_url: String) -> Self {
        Self {
            client: Client::builder()
                .no_proxy()
                .redirect(reqwest::redirect::Policy::none())
                .build()
                .unwrap_or_default(),
            api_key: "local-test".into(),
            base_url,
            api: ModelApi::OpenaiCompletions,
            max_tokens: None,
        }
    }
}

pub(crate) fn preview(text: &str, limit: usize) -> String {
    let mut chars = text.chars();
    let prefix: String = chars.by_ref().take(limit).collect();
    if chars.next().is_some() {
        format!("{prefix}…")
    } else {
        prefix
    }
}

#[cfg(test)]
#[path = "tests/gateway_policy.rs"]
mod policy_tests;

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod protocol_tests {
    use super::*;
    use crate::services::ai_translator::AITranslator;
    use std::io::{Read, Write};
    use std::net::TcpListener;
    use std::thread;

    fn mock(response: &'static str) -> (String, thread::JoinHandle<String>) {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let handle = thread::spawn(move || {
            let (mut stream, _) = listener.accept().unwrap();
            stream
                .set_read_timeout(Some(Duration::from_secs(5)))
                .unwrap();
            let mut bytes = Vec::new();
            loop {
                let mut chunk = [0; 4096];
                let count = stream.read(&mut chunk).unwrap();
                assert!(count > 0);
                bytes.extend_from_slice(&chunk[..count]);
                if let Some(end) = bytes.windows(4).position(|part| part == b"\r\n\r\n") {
                    let headers = String::from_utf8_lossy(&bytes[..end]).to_lowercase();
                    let length: usize = headers
                        .lines()
                        .find_map(|line| line.strip_prefix("content-length:"))
                        .unwrap()
                        .trim()
                        .parse()
                        .unwrap();
                    if bytes.len() >= end + 4 + length {
                        break;
                    }
                }
            }
            let request = String::from_utf8(bytes).unwrap();
            let reply = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",
                response.len(),
                response
            );
            stream.write_all(reply.as_bytes()).unwrap();
            request
        });
        (address, handle)
    }

    #[tokio::test]
    async fn builtin_catalog_protocols_reach_request_path_once() {
        use crate::services::ai::{
            builtin_catalog::register_builtin_providers, provider::with_global_registry,
        };
        register_builtin_providers().unwrap();
        for id in [
            "openai", "deepseek", "moonshot", "zhipu", "gemini", "minimax",
        ] {
            let provider = with_global_registry(|registry| registry.get_provider_info(id)).unwrap();
            let url = reqwest::Url::parse(&provider.default_url).unwrap();
            let (suffix, response) = if provider.api == ModelApi::AnthropicMessages {
                (
                    "/messages",
                    r#"{"content":[{"type":"thinking","thinking":"private reasoning"},{"type":"text","text":"[{\"id\":1,\"translation\":\"完成\"}]"}]}"#,
                )
            } else {
                (
                    "/chat/completions",
                    r#"{"choices":[{"message":{"content":"[{\"id\":1,\"translation\":\"完成\"}]"}}]}"#,
                )
            };
            let (origin, server) = mock(response);
            let base = format!("{}{}", origin, url.path().trim_end_matches('/'));
            let mut client = ProviderClient::for_test(base);
            client.api = provider.api;
            let mut translator = AITranslator::for_test_with_client(
                client,
                provider.default_model,
                Some("zh-CN"),
                None,
            );
            let result = translator
                .translate_with_ai(vec!["Complete".into()])
                .await
                .unwrap();
            assert_eq!(result, ["完成"]);
            let request = server.join().unwrap();
            let expected_path = format!("{}{suffix}", url.path().trim_end_matches('/'));
            assert!(
                request.starts_with(&format!("POST {expected_path} HTTP/1.1")),
                "{id}: {}",
                request.lines().next().unwrap()
            );
            assert_eq!(expected_path.matches(suffix).count(), 1);
            if id == "minimax" {
                assert_eq!(expected_path, "/anthropic/v1/messages");
                assert!(request.contains("anthropic-version:"));
            }
        }
    }

    #[tokio::test]
    async fn protocol_requests_and_usage_are_normalized() {
        let cases = [
            (
                ModelApi::OpenaiCompletions,
                "/chat/completions",
                r#"{"choices":[{"message":{"content":"[{\"id\":1,\"translation\":\"完成\"}]"}}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}"#,
            ),
            (
                ModelApi::OpenaiResponses,
                "/responses",
                r#"{"output":[{"type":"message","content":[{"type":"output_text","text":"[{\"id\":1,\"translation\":\"响应\"}]"}]}],"usage":{"input_tokens":4,"output_tokens":5}}"#,
            ),
            (
                ModelApi::AnthropicMessages,
                "/messages",
                r#"{"content":[{"type":"text","text":"[{\"id\":1,\"translation\":\"消息\"}]"}],"usage":{"input_tokens":6,"output_tokens":7}}"#,
            ),
        ];
        for (api, path, response) in cases {
            let (base, server) = mock(response);
            let mut client = ProviderClient::for_test(base);
            client.api = api;
            client.max_tokens = Some(123);
            client.api_key = "test-key".into();
            let mut translator = AITranslator::for_test_with_client(
                client,
                "unknown-custom-model".into(),
                Some("zh-CN"),
                None,
            );
            let output = translator
                .translate_with_ai(vec!["source".into()])
                .await
                .unwrap();
            let expected = match api {
                ModelApi::OpenaiCompletions => "完成",
                ModelApi::OpenaiResponses => "响应",
                ModelApi::AnthropicMessages => "消息",
            };
            assert_eq!(output, vec![expected.to_string()]);
            let stats = translator.get_token_stats();
            let expected_tokens = match api {
                ModelApi::OpenaiCompletions => (2, 3),
                ModelApi::OpenaiResponses => (4, 5),
                ModelApi::AnthropicMessages => (6, 7),
            };
            assert_eq!(stats.input_tokens, expected_tokens.0);
            assert_eq!(stats.output_tokens, expected_tokens.1);
            assert_eq!(stats.total_tokens, expected_tokens.0 + expected_tokens.1);
            assert_eq!(stats.cost, 0.0);
            assert_eq!(stats.unpriced_requests, 1);
            let request = server.join().unwrap();
            assert!(request.starts_with(&format!("POST {path} HTTP/1.1")));
            assert!(request.contains("unknown-custom-model"));
            assert!(request.contains("source"));
            match api {
                ModelApi::AnthropicMessages => assert!(
                    request.contains("x-api-key: test-key")
                        && request.contains("authorization: Bearer test-key")
                        && request.contains("anthropic-version: 2023-06-01")
                        && request.contains("\"max_tokens\":123")
                ),
                ModelApi::OpenaiResponses => assert!(
                    request.contains("\"instructions\"")
                        && request.contains("\"input\"")
                        && request.contains("\"max_output_tokens\":123")
                ),
                _ => assert!(
                    request.contains("authorization: Bearer test-key")
                        && request.contains("\"max_tokens\":123")
                ),
            }
        }
    }

    #[tokio::test]
    async fn contextual_refinement_rejects_explicitly_incomplete_text_but_records_usage() {
        use crate::services::batch_progress_channel::TranslationInput;
        for (api, response) in [
            (
                ModelApi::OpenaiCompletions,
                r#"{"choices":[{"message":{"content":"这是半句"},"finish_reason":"length"}],"usage":{"prompt_tokens":2,"completion_tokens":3}}"#,
            ),
            (
                ModelApi::OpenaiResponses,
                r#"{"status":"incomplete","incomplete_details":{"reason":"max_output_tokens"},"output":[{"type":"message","content":[{"type":"output_text","text":"这是半句"}]}],"usage":{"input_tokens":2,"output_tokens":3}}"#,
            ),
            (
                ModelApi::AnthropicMessages,
                r#"{"stop_reason":"max_tokens","content":[{"type":"text","text":"这是半句"}],"usage":{"input_tokens":2,"output_tokens":3}}"#,
            ),
        ] {
            let (base, server) = mock(response);
            let mut client = ProviderClient::for_test(base);
            client.api = api;
            let mut translator = AITranslator::for_test_with_client(
                client,
                "unknown-custom-model".into(),
                Some("zh-CN"),
                None,
            );
            let error = translator
                .translate_with_context_prompt(
                    TranslationInput {
                        text: "This is a full sentence".into(),
                        context: None,
                    },
                    "Retranslate for clarity".into(),
                )
                .await
                .unwrap_err();
            assert!(error.to_string().contains("模型响应未完成"));
            assert_eq!(translator.get_token_stats().total_tokens, 5);
            server.join().unwrap();
        }
    }

    #[tokio::test]
    async fn entry_assist_sends_plain_text_request_with_editor_context() {
        use crate::services::entry_assist::{EntryAssistRequest, suggest_translation};
        use crate::services::model_config::AIConfig;

        let (base_url, server) =
            mock(r#"{"choices":[{"message":{"content":"<b>打开 {name}</b>"}}]}"#);
        let config = AIConfig {
            base_url,
            api: ModelApi::OpenaiCompletions,
            api_key: "test-key".into(),
            model: "selected-model".into(),
            provider_id: "local".into(),
            catalog_provider_id: None,
            max_tokens: Some(300),
            proxy: None,
        };
        let payload = serde_json::json!({
            "source": "<b>Open {name}</b>", "currentTarget": "开启", "mode": "align_terms",
            "context": "menu.file", "comment": "verb", "targetLang": "zh-CN",
            "matchedTerms": [{"source": "Open", "preferred": "打开"}],
            "qaIssues": ["Missing {name}"],
        });
        let request: EntryAssistRequest = serde_json::from_value(payload.clone()).unwrap();
        let text = suggest_translation(config, 5, request).await.unwrap();
        assert_eq!(text, "<b>打开 {name}</b>");
        let wire = server.join().unwrap();
        assert!(wire.starts_with("POST /chat/completions HTTP/1.1"));
        assert!(wire.contains("authorization: Bearer test-key"));
        let (_, body) = wire.split_once("\r\n\r\n").unwrap();
        let body: serde_json::Value = serde_json::from_str(body).unwrap();
        assert_eq!(body["model"], "selected-model");
        assert_eq!(body["max_tokens"], 300);
        let system = body["messages"][0]["content"].as_str().unwrap();
        assert!(system.contains("preferred terms") && system.contains("plain translated text"));
        let user: serde_json::Value =
            serde_json::from_str(body["messages"][1]["content"].as_str().unwrap()).unwrap();
        for key in [
            "source",
            "currentTarget",
            "context",
            "comment",
            "matchedTerms",
            "qaIssues",
        ] {
            assert_eq!(user[key], payload[key], "{key}");
        }
        assert_eq!(user["targetLang"], "zh-Hans");
    }

    #[test]
    fn empty_protocol_text_is_rejected_by_response_validation() {
        let empty = parse_api_response(
            ModelApi::AnthropicMessages,
            r#"{"content":[{"type":"image","source":{}}]}"#,
        )
        .unwrap();
        assert!(empty.content.is_empty());
    }

    #[test]
    fn usage_cache_fields_are_normalized_for_all_protocols() {
        let deepseek = parse_api_response(
            ModelApi::OpenaiCompletions,
            r#"{"choices":[{"message":{"content":"ok"}}],"usage":{"prompt_tokens":10,"completion_tokens":2,"prompt_cache_hit_tokens":7}}"#,
        ).unwrap().usage.unwrap();
        assert_eq!((deepseek.input_tokens, deepseek.cache_read_tokens), (10, 7));
        let responses = parse_api_response(
            ModelApi::OpenaiResponses,
            r#"{"output":[],"usage":{"input_tokens":10,"output_tokens":2,"input_tokens_details":{"cached_tokens":4}}}"#,
        ).unwrap().usage.unwrap();
        assert_eq!(responses.cache_read_tokens, 4);
        let anthropic = parse_api_response(
            ModelApi::AnthropicMessages,
            r#"{"content":[],"usage":{"input_tokens":10,"output_tokens":2,"cache_read_input_tokens":3,"cache_creation_input_tokens":2}}"#,
        ).unwrap().usage.unwrap();
        assert_eq!(
            (
                anthropic.input_tokens,
                anthropic.cache_read_tokens,
                anthropic.cache_write_tokens
            ),
            (15, 3, 2)
        );
    }
}
