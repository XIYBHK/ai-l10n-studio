//! Provider HTTP requests and retry policy.

use super::ai_translator::ProxyConfig;
use super::model_config::ModelApi;
use super::response_validator::{ChatResponse, parse_api_response};
use crate::error::AppError;
use reqwest::{Client, ClientBuilder};
use serde::{Deserialize, Serialize};
use std::time::Duration;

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
            client: builder.build()?,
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
        for attempt in 0..3 {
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
                let mut builder = self.client.post(url).timeout(timeout);
                builder = match self.api {
                    ModelApi::AnthropicMessages => builder.bearer_auth(&self.api_key).header("x-api-key", &self.api_key).header("anthropic-version", "2023-06-01"),
                    _ if !self.api_key.is_empty() => builder.bearer_auth(&self.api_key),
                    _ => builder,
                };
                let response = builder.json(&body).send().await?;
                let status = response.status();
                let body = response.text().await?;
                if !status.is_success() {
                    return Err(AppError::translation(
                        format!("API请求失败({}): {}", status.as_u16(), preview(&body, 500)),
                        status.as_u16() == 429 || status.is_server_error(),
                    ));
                }
                parse_api_response(self.api, &body).map_err(|error| {
                    AppError::parse(format!("无法解析AI响应: {error}; {}", preview(&body, 500)))
                })
            }
            .await;
            match outcome {
                Err(error) if error.is_retryable() && attempt < 2 => {
                    tokio::time::sleep(Duration::from_secs(1 << attempt)).await
                }
                result => return result,
            }
        }
        Err(AppError::translation("翻译请求重试耗尽", false))
    }

    #[cfg(test)]
    pub(super) fn for_test(base_url: String) -> Self {
        Self {
            client: Client::builder().no_proxy().build().unwrap_or_default(),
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
                    r#"{"content":[{"type":"thinking","thinking":"private reasoning"},{"type":"text","text":"[\"完成\"]"}]}"#,
                )
            } else {
                (
                    "/chat/completions",
                    r#"{"choices":[{"message":{"content":"[\"完成\"]"}}]}"#,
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
                r#"{"choices":[{"message":{"content":"[\"完成\"]"}}],"usage":{"prompt_tokens":2,"completion_tokens":3,"total_tokens":5}}"#,
            ),
            (
                ModelApi::OpenaiResponses,
                "/responses",
                r#"{"output":[{"type":"message","content":[{"type":"output_text","text":"[\"响应\"]"}]}],"usage":{"input_tokens":4,"output_tokens":5}}"#,
            ),
            (
                ModelApi::AnthropicMessages,
                "/messages",
                r#"{"content":[{"type":"text","text":"[\"消息\"]"}],"usage":{"input_tokens":6,"output_tokens":7}}"#,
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
