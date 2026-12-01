#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::*;
use crate::services::{
    AITranslator, ai::model_discovery::discover_models, model_config::ModelProviderProfile,
};
use chrono::{TimeZone, Utc};
use tokio::{
    io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader},
    net::TcpListener,
    time::timeout,
};

const KEY: &str = "fixture-gateway-credential";

fn client(url: String) -> ProviderClient {
    ProviderClient::new(
        ProviderClient::builder(None).unwrap(),
        KEY.into(),
        url,
        ModelApi::OpenaiCompletions,
        None,
    )
    .unwrap()
}

async fn local_endpoint() -> (TcpListener, String) {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}/v1", listener.local_addr().unwrap());
    (listener, url)
}

async fn reply(listener: &TcpListener, headers: &str, body: &str) -> Instant {
    let (mut socket, _) = timeout(Duration::from_secs(8), listener.accept())
        .await
        .unwrap()
        .unwrap();
    let arrival = Instant::now();
    let mut reader = BufReader::new(&mut socket);
    let mut length = 0;
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).await.unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        if let Some((name, value)) = line.split_once(':') {
            if name.eq_ignore_ascii_case("content-length") {
                length = value.trim().parse().unwrap();
            }
        }
    }
    reader.read_exact(&mut vec![0; length]).await.unwrap();
    let wire = format!(
        "HTTP/1.1 {headers}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(wire.as_bytes()).await.unwrap();
    arrival
}

#[tokio::test]
async fn gateway_and_discovery_errors_keep_only_safe_diagnostics() {
    let (listener, url) = local_endpoint().await;
    let mut translator = AITranslator::for_test_with_client(
        client(url.clone()),
        "audit-model".into(),
        Some("en"),
        None,
    );
    let headers = "401 Unauthorized\r\nx-request-id: audit-request-401";
    let body = format!("invalid {KEY}, Bearer sample-private, sk-private-fixture");
    let (result, _) = tokio::join!(
        translator.translate_with_custom_user_prompt("audit-status-only".into()),
        reply(&listener, headers, &body)
    );
    let error = result.unwrap_err();
    assert!(!error.is_retryable());
    let diagnostic = error.to_string();
    let history = crate::services::format_prompt_logs();
    let mut profile: ModelProviderProfile = serde_json::from_value(serde_json::json!({
        "id":"audit", "displayName":"audit", "api":"openai-completions", "baseUrl":url, "models":[]
    }))
    .unwrap();
    profile.api_key = KEY.into();
    let (models, _) = tokio::join!(discover_models(&profile), reply(&listener, headers, &body));
    for text in [&diagnostic, &history, &models.unwrap_err().to_string()] {
        assert!(text.contains("401") && text.contains("audit-request-401"));
        for secret in [KEY, "sample-private", "sk-private-fixture"] {
            assert!(!text.contains(secret));
        }
    }
    assert!(history.contains(&diagnostic));
    let masked = crate::services::prompt_logger::redact_diagnostic(
        "sk-example.extra / Bearer fixture",
        "sk-example.extra",
    );
    assert!(!masked.contains("extra") && !masked.contains("fixture"));
    for id in [
        KEY,
        "req-sk-private",
        "Bearer hidden",
        "a different message",
    ] {
        let mut fields = HeaderMap::new();
        fields.insert("request-id", id.parse().unwrap());
        assert!(!provider_http_summary(StatusCode::UNAUTHORIZED, &fields, KEY).contains(id));
    }
    let mut fields = HeaderMap::new();
    fields.insert("request-id", "alternate-123".parse().unwrap());
    assert!(provider_http_summary(StatusCode::BAD_GATEWAY, &fields, KEY).contains("alternate-123"));
    let (bad, _) = tokio::join!(
        translator.translate_with_custom_user_prompt("invalid-json".into()),
        reply(&listener, "200 OK", &body)
    );
    assert!(!bad.unwrap_err().to_string().contains(KEY));
}

#[tokio::test]
async fn cleartext_remote_credentials_are_rejected_before_transport() {
    let address = "http://example.invalid/v1";
    assert!(
        ProviderClient::new(
            ProviderClient::builder(None).unwrap(),
            KEY.into(),
            address.into(),
            ModelApi::OpenaiCompletions,
            None
        )
        .unwrap_err()
        .to_string()
        .contains("HTTPS")
    );
    let sender = ProviderClient::for_test(address.into());
    let request = ChatRequest::new("test", "", String::new());
    let error = sender
        .send_request(&request, Duration::from_secs(1))
        .await
        .err()
        .unwrap();
    assert!(error.to_string().contains("HTTPS") && !error.is_retryable());
    let mut profile: ModelProviderProfile = serde_json::from_value(serde_json::json!({
        "id":"test", "displayName":"test", "api":"openai-completions", "baseUrl":address, "models":[]
    })).unwrap();
    profile.api_key = KEY.into();
    assert!(
        discover_models(&profile)
            .await
            .unwrap_err()
            .to_string()
            .contains("HTTPS")
    );
}

#[tokio::test]
async fn authenticated_loopback_sends_translation_and_discovery_directly() {
    let (listener, url) = local_endpoint().await;
    let (proxy, _) = local_endpoint().await;
    let profile = ModelProviderProfile {
        id: "direct".into(),
        display_name: "direct".into(),
        catalog_provider_id: None,
        api: ModelApi::OpenaiCompletions,
        base_url: url,
        models: vec![],
        api_key: KEY.into(),
        proxy: Some(ProxyConfig {
            enabled: true,
            host: "127.0.0.1".into(),
            port: proxy.local_addr().unwrap().port(),
        }),
    };
    let sender = ProviderClient::new(
        ProviderClient::builder(profile.proxy.as_ref()).unwrap(),
        KEY.into(),
        profile.base_url.clone(),
        profile.api,
        None,
    )
    .unwrap();
    let request = ChatRequest::new("test", "", String::new());
    let (answer, _) = tokio::join!(
        sender.send_request(&request, Duration::from_secs(3)),
        reply(
            &listener,
            "200 OK",
            r#"{"choices":[{"message":{"content":"ok"}}]}"#
        )
    );
    assert_eq!(answer.unwrap().content, "ok");
    let (models, _) = tokio::join!(
        discover_models(&profile),
        reply(&listener, "200 OK", r#"{"data":[{"id":"direct"}]}"#)
    );
    assert_eq!(models.unwrap()[0].id, "direct");
    assert!(
        timeout(Duration::from_millis(50), proxy.accept())
            .await
            .is_err()
    );
}

#[tokio::test]
async fn client_errors_and_redirects_stop_immediately_and_server_errors_get_three_attempts() {
    let (listener, url) = local_endpoint().await;
    let sender = client(url.clone());
    let request = ChatRequest::new("test", "", String::new());
    for code in [400, 401, 403, 301, 302, 307] {
        let headers = format!("{code} Test\r\nLocation: {url}/unused");
        let (result, _) = tokio::join!(
            sender.send_request(&request, Duration::from_secs(2)),
            reply(&listener, &headers, "")
        );
        let error = result.err().unwrap();
        assert!(error.to_string().contains(&code.to_string()) && !error.is_retryable());
    }
    let (result, _) = tokio::join!(
        sender.send_request(&request, Duration::from_secs(5)),
        async {
            for header in ["500 Error", "502 Error", "504 Error"] {
                reply(&listener, header, "").await;
            }
        }
    );
    assert!(result.err().unwrap().to_string().contains("504"));
    assert!(
        timeout(Duration::from_millis(50), listener.accept())
            .await
            .is_err()
    );
}

#[test]
fn retry_after_parses_http_dates_and_nonnegative_seconds() {
    let now = Utc.with_ymd_and_hms(2026, 12, 2, 12, 0, 0).unwrap();
    for value in [
        "8",
        "Wed, 02 Dec 2026 12:00:08 GMT",
        "Wednesday, 02-Dec-26 12:00:08 GMT",
        "Wed Dec  2 12:00:08 2026",
    ] {
        assert_eq!(
            retry_after(value, now),
            Some(Duration::from_secs(8)),
            "{value}"
        );
    }
    assert_eq!(retry_after("0", now), Some(Duration::ZERO));
    for invalid in [
        "",
        "-1",
        "+1",
        "1.2",
        "soon",
        "Wed, 2 Dec 2026 12:0:08 GMT",
        "Monday, 02-Dec-26 12:00:08 GMT",
        "Tue, 01 Dec 2026 12:00:00 GMT",
    ] {
        assert_eq!(retry_after(invalid, now), None);
    }
}

#[tokio::test]
async fn rate_limit_waits_for_seconds_and_stops_when_over_budget() {
    let (listener, url) = local_endpoint().await;
    let sender = client(url);
    let request = ChatRequest::new("test", "", String::new());
    let (answer, elapsed) = tokio::join!(
        sender.send_request(&request, Duration::from_secs(10)),
        async {
            let first = reply(&listener, "429 Too Many Requests\r\nRetry-After: 1", "").await;
            let second = reply(
                &listener,
                "200 OK",
                r#"{"choices":[{"message":{"content":"ok"}}]}"#,
            )
            .await;
            second - first
        }
    );
    assert_eq!(answer.unwrap().content, "ok");
    assert!(elapsed >= Duration::from_secs(1));
    for (header, budget) in [("3600", 7200), ("10", 2), ("999999999999999999999999", 30)] {
        let response = format!(
            "429 Too Many Requests\r\nRetry-After: {header}\r\nrequest-id: limited-request"
        );
        let result = timeout(Duration::from_secs(2), async {
            let (result, _) = tokio::join!(
                sender.send_request(&request, Duration::from_secs(budget)),
                reply(&listener, &response, "")
            );
            result
        })
        .await
        .unwrap()
        .err()
        .unwrap();
        assert!(!result.is_retryable());
        assert!(
            result.to_string().contains("429")
                && result.to_string().contains("预算")
                && result.to_string().contains("limited-request")
        );
    }
}

#[tokio::test]
async fn cancelling_during_retry_after_drops_the_wait() {
    let (listener, url) = local_endpoint().await;
    let sender = client(url);
    let request = ChatRequest::new("test", "", String::new());
    let token = tokio_util::sync::CancellationToken::new();
    let (result, _) = timeout(Duration::from_secs(2), async {
        tokio::join!(
            token.run_until_cancelled(sender.send_request(&request, Duration::from_secs(40))),
            async {
                reply(&listener, "429 Too Many Requests\r\nRetry-After: 20", "").await;
                tokio::time::sleep(Duration::from_millis(50)).await;
                token.cancel();
            }
        )
    })
    .await
    .unwrap();
    assert!(result.is_none());
    assert!(
        timeout(Duration::from_millis(50), listener.accept())
            .await
            .is_err()
    );
}
