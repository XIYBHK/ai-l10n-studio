//! Model discovery for provider profiles with resolved credentials.
use crate::{
    error::AppError,
    services::model_config::{ModelApi, ModelDefinition, ModelProviderProfile},
};
use std::{collections::HashSet, time::Duration};

pub(crate) async fn discover_models(
    profile: &ModelProviderProfile,
) -> Result<Vec<ModelDefinition>, AppError> {
    if let Some(catalog_id) = &profile.catalog_provider_id {
        let local_models = crate::services::ai::provider::with_global_registry(|registry| {
            let provider = registry
                .get_provider(catalog_id)
                .ok_or_else(|| AppError::config("内置供应商目录不存在"))?;
            if !profile.api_key.is_empty() {
                return Ok::<_, AppError>(None);
            }
            let mut models: Vec<_> = provider
                .get_models()
                .into_iter()
                .map(|model| ModelDefinition {
                    id: model.id,
                    name: Some(model.name),
                    context_window: u32::try_from(model.context_window).ok(),
                    max_tokens: u32::try_from(model.max_output_tokens).ok(),
                })
                .collect();
            // Connection presets can have a default model without pricing or limits.
            if models.is_empty() {
                models.push(ModelDefinition {
                    id: provider.default_model().to_string(),
                    name: None,
                    context_window: None,
                    max_tokens: None,
                });
            }
            Ok(Some(models))
        })?;
        if let Some(models) = local_models {
            return Ok(models);
        }
    }
    fetch_models(profile).await
}

async fn fetch_models(profile: &ModelProviderProfile) -> Result<Vec<ModelDefinition>, AppError> {
    let mut builder = reqwest::Client::builder()
        .no_proxy()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(30));
    if let Some(proxy) = &profile.proxy {
        if proxy.enabled {
            builder = builder.proxy(reqwest::Proxy::all(format!(
                "http://{}:{}",
                proxy.host, proxy.port
            ))?);
        }
    }
    let client = builder.build()?;
    let url = format!("{}/models", profile.base_url.trim_end_matches('/'));
    let mut rows = Vec::new();
    let mut cursor: Option<String> = None;
    let mut cursors = HashSet::new();
    for _ in 0..10 {
        let mut page_url =
            reqwest::Url::parse(&url).map_err(|error| AppError::config(error.to_string()))?;
        if profile.api == ModelApi::AnthropicMessages {
            page_url.query_pairs_mut().append_pair("limit", "1000");
            if let Some(after) = &cursor {
                page_url.query_pairs_mut().append_pair("after_id", after);
            }
        }
        let mut request = client.get(page_url);
        if profile.api == ModelApi::AnthropicMessages {
            request = request.header("anthropic-version", "2023-06-01");
            if !profile.api_key.is_empty() {
                request = if profile.catalog_provider_id.as_deref() == Some("minimax") {
                    request.bearer_auth(&profile.api_key)
                } else {
                    request.header("x-api-key", &profile.api_key)
                };
            }
        } else if !profile.api_key.is_empty() {
            request = request.bearer_auth(&profile.api_key);
        }
        let response = request.send().await?;
        if !response.status().is_success() {
            return Err(AppError::network(format!(
                "模型发现返回 HTTP {}",
                response.status()
            )));
        }
        let value: serde_json::Value = response.json().await?;
        let page = value
            .get("data")
            .and_then(|data| data.as_array())
            .ok_or_else(|| AppError::parse("模型发现响应缺少 data 数组，请手动添加模型"))?;
        rows.extend(page.iter().cloned());
        if value.get("has_more").and_then(|flag| flag.as_bool()) != Some(true) {
            return Ok(enrich_catalog_models(
                profile,
                parse_models(serde_json::json!({"data": rows}))?,
            ));
        }
        if profile.api != ModelApi::AnthropicMessages {
            return Err(AppError::parse(
                "服务返回分页模型目录，请手动添加尚未列出的模型",
            ));
        }
        let next_cursor = value
            .get("last_id")
            .and_then(|id| id.as_str())
            .filter(|id| !id.is_empty())
            .ok_or_else(|| AppError::parse("模型目录分页缺少 last_id"))?
            .to_string();
        if !cursors.insert(next_cursor.clone()) {
            return Err(AppError::parse("模型目录返回重复分页游标"));
        }
        cursor = Some(next_cursor);
    }
    Err(AppError::parse("模型目录超过 10 页，请手动添加模型"))
}

fn enrich_catalog_models(
    profile: &ModelProviderProfile,
    mut models: Vec<ModelDefinition>,
) -> Vec<ModelDefinition> {
    crate::services::ai::provider::with_global_registry(|registry| {
        for model in &mut models {
            let provider = match &profile.catalog_provider_id {
                Some(id) => registry.get_provider(id),
                None => registry.find_catalog_provider_for_endpoint(
                    &profile.base_url,
                    profile.api,
                    &model.id,
                ),
            };
            if let Some(provider) = provider {
                if let Some(info) = provider.get_model_info(&model.id) {
                    if model
                        .name
                        .as_deref()
                        .is_none_or(|name| name.trim().is_empty())
                    {
                        model.name = Some(info.name);
                    }
                    if model.context_window.is_none() {
                        model.context_window = u32::try_from(info.context_window)
                            .ok()
                            .filter(|window| model.max_tokens.is_none_or(|max| max <= *window));
                    }
                    if model.max_tokens.is_none() {
                        model.max_tokens = u32::try_from(info.max_output_tokens)
                            .ok()
                            .map(|maximum| maximum.min(model.context_window.unwrap_or(maximum)));
                    }
                }
            }
        }
        models
    })
}

fn parse_models(value: serde_json::Value) -> Result<Vec<ModelDefinition>, AppError> {
    let rows = value
        .get("data")
        .and_then(|data| data.as_array())
        .ok_or_else(|| AppError::parse("模型发现响应缺少 data 数组，请手动添加模型"))?;
    let mut seen = HashSet::new();
    let models: Vec<_> = rows
        .iter()
        .filter_map(|row| {
            let id = row.get("id")?.as_str()?.trim();
            if id.is_empty() || !seen.insert(id.to_string()) {
                return None;
            }
            Some(ModelDefinition {
                id: id.to_string(),
                name: row
                    .get("display_name")
                    .or_else(|| row.get("name"))
                    .and_then(|name| name.as_str())
                    .map(str::to_string),
                context_window: row
                    .get("context_window")
                    .or_else(|| row.get("max_input_tokens"))
                    .and_then(|n| n.as_u64())
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|n| *n > 0),
                max_tokens: row
                    .get("max_tokens")
                    .and_then(|n| n.as_u64())
                    .and_then(|n| u32::try_from(n).ok())
                    .filter(|n| *n > 0),
            })
        })
        .collect();
    if models.is_empty() {
        return Err(AppError::parse("没有发现模型，请手动添加模型 ID"));
    }
    Ok(models)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    fn profile() -> ModelProviderProfile {
        ModelProviderProfile {
            id: "local".into(),
            display_name: "Local".into(),
            catalog_provider_id: None,
            api: ModelApi::OpenaiCompletions,
            base_url: "http://localhost:8080/v1".into(),
            models: vec![ModelDefinition {
                id: "one".into(),
                name: None,
                context_window: None,
                max_tokens: None,
            }],
            proxy: None,
            api_key: String::new(),
        }
    }

    #[tokio::test]
    async fn builtin_discovery_without_a_key_uses_local_models() {
        use crate::services::ai::builtin_catalog::register_builtin_providers;

        register_builtin_providers().unwrap();
        let mut provider = profile();
        provider.base_url = "http://127.0.0.1:1/v1".into();
        provider.catalog_provider_id = Some("deepseek".into());
        let models = discover_models(&provider).await.unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].id, "deepseek-flash");
        assert_eq!(models[0].context_window, Some(1048576));
        assert_eq!(models[0].max_tokens, Some(393216));

        for (id, default_model) in [
            ("qwen", "qwen-plus"),
            ("siliconflow", "deepseek-ai/DeepSeek-V4-Flash"),
        ] {
            provider.catalog_provider_id = Some(id.into());
            assert_eq!(
                discover_models(&provider).await.unwrap(),
                [ModelDefinition {
                    id: default_model.into(),
                    name: None,
                    context_window: None,
                    max_tokens: None,
                }]
            );
        }
    }

    #[tokio::test]
    async fn anthropic_discovery_follows_pages_and_authenticates() {
        assert_anthropic_discovery(None, "x-api-key: local-dummy-key").await;
        assert_anthropic_discovery(Some("minimax"), "authorization: Bearer local-dummy-key").await;
    }

    async fn assert_anthropic_discovery(catalog_id: Option<&str>, auth_header: &'static str) {
        use std::io::{Read, Write};
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let mut provider = profile();
        provider.catalog_provider_id = catalog_id.map(str::to_string);
        provider.base_url = format!("http://{}/v1", listener.local_addr().unwrap());
        provider.api = ModelApi::AnthropicMessages;
        provider.api_key = "local-dummy-key".into();
        let server = std::thread::spawn(move || {
            for page in 0..2 {
                let (mut stream, _) = listener.accept().unwrap();
                stream
                    .set_read_timeout(Some(Duration::from_secs(5)))
                    .unwrap();
                let mut bytes = Vec::new();
                while !bytes.windows(4).any(|part| part == b"\r\n\r\n") {
                    let mut buffer = [0; 1024];
                    let count = stream.read(&mut buffer).unwrap();
                    assert!(count > 0);
                    bytes.extend_from_slice(&buffer[..count]);
                }
                let request = String::from_utf8(bytes).unwrap();
                assert!(request.starts_with("GET /v1/models?limit=1000"));
                assert!(request.contains(auth_header));
                assert!(request.contains("anthropic-version: 2023-06-01"));
                if page == 1 {
                    assert!(request.contains("after_id=first"));
                }
                let body = if page == 0 {
                    r#"{"data":[{"id":"first","max_input_tokens":1000,"max_tokens":100}],"has_more":true,"last_id":"first"}"#
                } else {
                    r#"{"data":[{"id":"second"}],"has_more":false,"last_id":"second"}"#
                };
                write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
            }
        });
        let models = fetch_models(&provider).await.unwrap();
        server.join().unwrap();
        assert_eq!(
            models
                .iter()
                .map(|model| model.id.as_str())
                .collect::<Vec<_>>(),
            ["first", "second"]
        );
        assert_eq!(models[0].context_window, Some(1000));
    }

    #[test]
    fn discovery_deduplicates_without_inventing_limits() {
        let models = parse_models(serde_json::json!({"data":[{"id":"model"},{"id":"model"},{"id":"two","display_name":"Two"},{}]})).unwrap();
        assert_eq!(models.len(), 2);
        assert_eq!(models[0].context_window, None);
        assert!(parse_models(serde_json::json!({"error":"bad"})).is_err());
    }

    #[test]
    fn official_discovery_enriches_missing_metadata_without_overriding_or_adding_models() {
        use crate::services::ai::builtin_catalog::register_builtin_providers;
        register_builtin_providers().unwrap();
        let mut official = profile();
        official.base_url = "https://api.deepseek.com".into();
        let discovered = vec![ModelDefinition {
            id: "deepseek-flash".into(),
            name: Some("Custom name".into()),
            context_window: Some(8192),
            max_tokens: None,
        }];
        let enriched = enrich_catalog_models(&official, discovered);
        assert_eq!(enriched.len(), 1);
        assert_eq!(enriched[0].name.as_deref(), Some("Custom name"));
        assert_eq!(enriched[0].context_window, Some(8192));
        assert_eq!(enriched[0].max_tokens, Some(8192));
        let mut blank = enriched;
        blank[0].name = Some("  ".into());
        blank[0].context_window = None;
        let enriched = enrich_catalog_models(&official, blank);
        assert_eq!(enriched[0].name.as_deref(), Some("DeepSeek-V4.1-Flash"));
        assert_eq!(enriched[0].context_window, Some(1048576));

        let remote_max = ModelDefinition {
            context_window: None,
            max_tokens: Some(2_000_000),
            ..enriched[0].clone()
        };
        let remote_max = enrich_catalog_models(&official, vec![remote_max]);
        assert_eq!(remote_max[0].context_window, None);
        assert_eq!(remote_max[0].max_tokens, Some(2_000_000));

        official.base_url = "https://third-party.invalid".into();
        let mut blank = enriched;
        blank[0].context_window = None;
        assert!(
            enrich_catalog_models(&official, blank)[0]
                .context_window
                .is_none()
        );
    }
}
