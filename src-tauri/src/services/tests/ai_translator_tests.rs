#![allow(clippy::unwrap_used, clippy::expect_used)]

use crate::services::ai::{
    ModelInfo,
    provider::{AIProvider, with_global_registry_mut},
};
use crate::services::ai_translator::{AIConfig, AITranslator, parse_translations};
use crate::services::batch_progress_channel::{TranslationInput, TranslationSource};
use crate::services::model_config::ModelApi;
use crate::services::placeholder_validator::validate_placeholders;
use crate::services::prompt_builder::build_inputs_prompt;
use crate::services::provider_client::preview;
use crate::services::translation_memory::{
    TranslationMemory, canonical_target_language, memory_key,
};
use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::time::Duration;

struct TestProvider;
impl AIProvider for TestProvider {
    fn id(&self) -> &str {
        "local-test"
    }
    fn display_name(&self) -> &str {
        "Local test"
    }
    fn default_url(&self) -> &str {
        "http://127.0.0.1:1"
    }
    fn api(&self) -> ModelApi {
        ModelApi::OpenaiCompletions
    }
    fn default_model(&self) -> &str {
        "local-test"
    }
    fn get_models(&self) -> Vec<ModelInfo> {
        vec![ModelInfo {
            id: "local-test".into(),
            name: "Local test".into(),
            provider: "local-test".into(),
            context_window: 4096,
            max_output_tokens: 2048,
            input_price: 1.0,
            output_price: 2.0,
            cache_reads_price: None,
            cache_writes_price: None,
            supports_cache: false,
            supports_images: false,
            description: None,
            recommended: false,
        }]
    }
}

pub(crate) fn register_test_provider() -> AIConfig {
    with_global_registry_mut(|registry| registry.register(TestProvider)).unwrap();
    AIConfig {
        provider_id: "local-test".into(),
        catalog_provider_id: Some("local-test".into()),
        api_key: "unused".into(),
        api: ModelApi::OpenaiCompletions,
        base_url: "http://127.0.0.1:1".into(),
        model: "local-test".into(),
        max_tokens: None,
        proxy: None,
    }
}

fn input(text: &str, context: Option<&str>) -> TranslationInput {
    TranslationInput {
        text: text.into(),
        context: context.map(str::to_string),
    }
}

fn batch_reply(translations: &[&str]) -> String {
    serde_json::to_string(
        &translations
            .iter()
            .enumerate()
            .map(|(index, translation)| {
                serde_json::json!({"id": index + 1, "translation": translation})
            })
            .collect::<Vec<_>>(),
    )
    .unwrap()
}

#[test]
fn language_and_context_isolation() {
    let mut tm = TranslationMemory::new();
    tm.clear();
    tm.add_translation("Open".into(), "打开".into(), Some("verb"), "zh-CN");
    tm.add_translation("Open".into(), "开放".into(), Some("adjective"), "zh-Hans");
    assert_eq!(
        tm.get_translation("Open", Some("verb"), "zh-Hans")
            .as_deref(),
        Some("打开")
    );
    assert_eq!(
        tm.get_translation("Open", Some("adjective"), "zh-CN")
            .as_deref(),
        Some("开放")
    );
    for lang in ["zh-TW", "zh-HK", "zh-Hant", "ja", ""] {
        assert!(tm.get_translation("Open", Some("verb"), lang).is_none());
    }
    assert!(tm.get_translation("Open", None, "zh-Hans").is_none());
    tm.memory.insert("Open".into(), "legacy".into());
    assert!(tm.get_translation("Open", None, "en").is_none());
    assert_eq!(canonical_target_language("ZH_tw"), "zh-Hant");
    assert_ne!(
        memory_key("a|b", Some("c"), "en"),
        memory_key("a", Some("b|c"), "en")
    );
}

#[test]
fn tm_round_trip_and_clear_preserve_empty_state() {
    let directory = tempfile::tempdir().unwrap();
    let path = directory.path().join("tm.json");
    let mut tm = TranslationMemory::new();
    tm.clear();
    tm.add_translation("a\n\"b".into(), "翻译".into(), Some("c|d"), "zh-HK");
    tm.save_to_file(&path).unwrap();
    let mut loaded = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(
        loaded
            .get_translation("a\n\"b", Some("c|d"), "zh-Hant")
            .as_deref(),
        Some("翻译")
    );
    loaded.clear();
    loaded.save_to_file(&path).unwrap();
    assert_eq!(
        TranslationMemory::new_from_file(&path).unwrap().get_size(),
        0
    );
    std::fs::write(&path, r#"{"learned":{"Open":"打开"}}"#).unwrap();
    assert!(TranslationMemory::new_from_file(&path).is_err());
}

#[test]
fn structured_response_preserves_newlines_numbers_and_whitespace() {
    let expected = ["  1. 开始\n下一行  ", "{0} %% | \\"];
    let response = serde_json::json!([
        {"id":1,"translation":expected[0]},
        {"id":2,"translation":expected[1]},
    ])
    .to_string();
    let parsed = parse_translations(&response, 2).unwrap();
    assert_eq!(parsed[0], "  1. 开始\n下一行  ");
    assert_eq!(parsed[1], "{0} %% | \\");
    assert!(
        parse_translations(r#"["one"]"#, 2)
            .unwrap_err()
            .to_string()
            .contains("ID")
    );
    assert!(parse_translations(r#"["one", 2]"#, 2).is_err());
    assert!(parse_translations(r#"[""]"#, 1).is_err());
    assert!(parse_translations("1. translated", 1).is_err());
    let one = serde_json::json!([{"id":1,"translation":"yes"}]).to_string();
    let fence = String::from(char::from(96)).repeat(3);
    assert_eq!(
        parse_translations(&format!("{}json\n{}\n{}", fence, one, fence), 1).unwrap(),
        ["yes"]
    );
    assert_eq!(
        parse_translations(&format!("{}json\r\n{}\r\n{}", fence, one, fence), 1).unwrap(),
        ["yes"]
    );
    assert_eq!(preview("你好𠮷世界", 3), "你好𠮷…");
}

#[test]
fn recognizes_supported_placeholders_and_allows_reordering() {
    for token in [
        "%s", "%d", "%f", "%u", "%i", "%x", "%X", "%1$s", "%.2f", "%(name)s", "{0}", "{name}",
        "{{name}}",
    ] {
        validate_placeholders(token, token).unwrap();
        assert!(validate_placeholders(token, "译文").is_err(), "{token}");
    }
    validate_placeholders(
        "File {name}: %1$s and %1$s, rounded to %.2f",
        "%.2f 是文件 {name} 中 %1$s 和 %1$s 的舍入结果",
    )
    .unwrap();
}

#[test]
fn ignores_literal_percent_signs_and_braces() {
    validate_placeholders("50% discount, %%s and {plain text}", "售价为原价的一半").unwrap();
    validate_placeholders("%%%d remaining", "剩余 %d").unwrap();
    validate_placeholders("{{name} and {{{name}}}", "普通文本").unwrap();
}

#[test]
fn reports_missing_extra_and_changed_placeholders() {
    for (source, translation, expected) in [
        ("%s %s", "%s", "缺少 %s ×1"),
        ("{0}", "{0} {0} {0}", "多出 {0} ×2"),
        ("%.2f", "%.3f", "缺少 %.2f ×1；多出 %.3f ×1"),
        ("{name}", "{{name}}", "缺少 {name} ×1；多出 {{name}} ×1"),
    ] {
        let error = validate_placeholders(source, translation).unwrap_err();
        assert!(error.to_string().contains(expected), "{error}");
        assert!(!error.is_retryable());
    }
}

#[test]
fn prompt_keeps_context_and_text_in_separate_json_fields() {
    let entry = input("a\nb", Some("menu\"title"));
    let guidance = Default::default();
    let prompt = build_inputs_prompt(std::iter::once((&entry, &guidance)), "zh-TW");
    let body: serde_json::Value = serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap();
    assert_eq!(body["entries"][0]["text"], "a\nb");
    assert_eq!(body["entries"][0]["context"], "menu\"title");
    assert!(prompt.contains("zh-Hant"));
}

pub(crate) fn serve_once(content: &str) -> (String, std::thread::JoinHandle<serde_json::Value>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let content = content.to_owned();
    let server = std::thread::spawn(move || serve_response(&listener, &content));
    (url, server)
}

pub(crate) fn serve_response(listener: &TcpListener, content: &str) -> serde_json::Value {
    respond(listener.accept().unwrap().0, content)
}

fn respond(mut stream: TcpStream, content: &str) -> serde_json::Value {
    let body = serde_json::json!({"choices":[{"message":{"role":"assistant","content":content}}],"usage":{"prompt_tokens":4,"completion_tokens":2,"total_tokens":6}}).to_string();
    stream
        .set_read_timeout(Some(Duration::from_secs(5)))
        .unwrap();
    let mut bytes = Vec::new();
    let mut buffer = [0; 2048];
    let request = loop {
        let count = stream.read(&mut buffer).unwrap();
        assert_ne!(count, 0);
        bytes.extend_from_slice(&buffer[..count]);
        if let Some(end) = bytes.windows(4).position(|window| window == b"\r\n\r\n") {
            let headers = String::from_utf8_lossy(&bytes[..end]);
            let size: usize = headers
                .lines()
                .find_map(|line| {
                    line.to_lowercase()
                        .strip_prefix("content-length:")
                        .map(|value| value.trim().parse().unwrap())
                })
                .unwrap();
            if bytes.len() >= end + 4 + size {
                break serde_json::from_slice(&bytes[end + 4..end + 4 + size]).unwrap();
            }
        }
    };
    write!(stream, "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}", body.len(), body).unwrap();
    request
}

#[tokio::test]
async fn csv_batch_request_counts_and_term_scaling() {
    use crate::formats::{LocalizationFormat, csv::CsvFormat};
    use crate::services::term_library::{TermEntry, TermLibrary};
    use std::time::Instant;

    for (identical, unrelated) in [(true, 0), (false, 0), (false, 1_000), (false, 10_000)] {
        let mut csv = String::from("context,source,target\n");
        for i in 0..100 {
            let id = if identical { 0 } else { i };
            csv.push_str(&format!("menu,Open {id},\n"));
        }
        let inputs: Vec<_> = CsvFormat
            .parse(&csv)
            .unwrap()
            .document
            .entries
            .into_iter()
            .map(|row| input(&row.msgid, Some(&row.msgctxt)))
            .collect();
        let mut library = TermLibrary::new();
        let timestamp = chrono::Utc::now();
        library.terms = (0..unrelated)
            .map(|i| TermEntry {
                source: format!("Other {i}"),
                user_translation: "其他".into(),
                ai_translation: String::new(),
                context: Some("other".into()),
                language: "zh-Hans".into(),
                frequency: 1,
                created_at: timestamp,
            })
            .collect();

        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = listener.local_addr().unwrap();
        let server = std::thread::spawn(move || {
            let size = if identical { 1 } else { 10 };
            let translations = vec!["打开"; size];
            let response = batch_reply(&translations);
            let mut requests = 0;
            for stream in listener.incoming() {
                let stream = stream.unwrap();
                if stream.peek(&mut [0]).unwrap() == 0 {
                    break;
                }
                let request = respond(stream, &response);
                let prompt = request["messages"][1]["content"].as_str().unwrap();
                let payload: serde_json::Value =
                    serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
                assert_eq!(payload["entries"].as_array().unwrap().len(), size);
                requests += 1;
            }
            requests
        });
        let mut translator =
            AITranslator::for_test(format!("http://{address}"), Some("zh-CN"), None);
        let started = Instant::now();
        translator.set_test_term_library(library);
        let mut translated = Vec::new();
        for chunk in inputs.chunks(10) {
            translated.extend(translator.translate_inputs(chunk).await.unwrap());
        }
        let elapsed = started.elapsed();
        drop(TcpStream::connect(address).unwrap());
        let requests = server.join().unwrap();
        assert_eq!(translated.len(), 100);
        assert!(translated.iter().all(|item| item.translation == "打开"));
        eprintln!(
            "identical={identical} terms={unrelated} http={requests} ms={:.3}",
            elapsed.as_secs_f64() * 1000.0
        );
        assert_eq!(requests, if identical { 1 } else { 10 });
    }
}

#[tokio::test]
async fn cross_batch_reuse_keeps_complete_context_and_plural_identity() {
    let contexts = [
        None,
        Some(""),
        Some("menu"),
        Some(r#"["menu",["first"]]"#),
        Some(r#"["menu",["second"]]"#),
        Some(r#"["menu",[],"file","files",0,"nplurals=2; plural=n!=1;"]"#),
        Some(r#"["menu",[],"file","files",1,"nplurals=2; plural=n!=1;"]"#),
        Some(r#"["menu",[],"file","files",1,"nplurals=2; plural=n>1;"]"#),
    ];
    let inputs: Vec<_> = contexts
        .iter()
        .map(|&context| input("files", context))
        .collect();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for (i, context) in contexts.iter().enumerate() {
            let reply = batch_reply(&[&format!("译文{i}")]);
            let request = serve_response(&listener, &reply);
            let prompt = request["messages"][1]["content"].as_str().unwrap();
            let payload: serde_json::Value =
                serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
            assert_eq!(payload["entries"][0]["context"], serde_json::json!(context));
        }
    });
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    for (i, entry) in inputs.iter().enumerate() {
        let items = translator
            .translate_inputs(std::slice::from_ref(entry))
            .await
            .unwrap();
        assert_eq!(items[0].source, TranslationSource::Ai);
        assert_eq!(items[0].translation, format!("译文{i}"));
    }
    server.join().unwrap();
    let reversed: Vec<_> = inputs.into_iter().rev().collect();
    let reused = translator.translate_inputs(&reversed).await.unwrap();
    for (i, item) in reused.iter().enumerate() {
        assert_eq!(item.index, i);
        assert_eq!(item.source, TranslationSource::Dedup);
        assert_eq!(item.translation, format!("译文{}", contexts.len() - i - 1));
    }
    assert_eq!(translator.batch_stats.deduplicated, contexts.len());
    assert_eq!(
        translator.get_token_stats().total_tokens,
        6 * contexts.len() as u32
    );
}

#[tokio::test]
async fn mixed_batches_keep_tm_hits_distinct_from_verified_ai_reuse() {
    use TranslationSource::{Ai, Dedup, Tm};
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for (source, translation) in [("Open", "打开"), ("Close", "关闭")] {
            let response = batch_reply(&[translation]);
            let request = serve_response(&listener, &response);
            let prompt = request["messages"][1]["content"].as_str().unwrap();
            let payload: serde_json::Value =
                serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
            let entries = payload["entries"].as_array().unwrap();
            assert_eq!(entries.len(), 1);
            assert_eq!(entries[0]["text"], source);
        }
    });
    let mut tm = TranslationMemory::new();
    tm.clear();
    tm.add_translation("Save".into(), "保存".into(), None, "zh-CN");
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), Some(tm));
    for (texts, expected_sources, counts) in [
        (&["Save", "Open", "Save"][..], &[Tm, Ai, Tm][..], (2, 1, 0)),
        (
            &["Open", "Save", "Close", "Save", "Close", "Open"][..],
            &[Dedup, Tm, Ai, Tm, Dedup, Dedup][..],
            (2, 1, 3),
        ),
        (&["Save", "Save"][..], &[Tm, Tm][..], (2, 0, 0)),
    ] {
        let inputs: Vec<_> = texts.iter().map(|text| input(text, None)).collect();
        let items = translator.translate_inputs(&inputs).await.unwrap();
        assert_eq!(items.len(), texts.len());
        for (i, item) in items.iter().enumerate() {
            assert_eq!(item.index, i);
            assert_eq!(item.source, expected_sources[i]);
            let expected = match texts[i] {
                "Save" => "保存",
                "Open" => "打开",
                _ => "关闭",
            };
            assert_eq!(item.translation, expected);
        }
        let stats = &translator.batch_stats;
        assert_eq!(
            (stats.tm_hits, stats.ai_translated, stats.deduplicated),
            counts
        );
    }
    server.join().unwrap();
    assert_eq!(translator.get_token_stats().total_tokens, 12);
    assert_eq!(translator.get_translation_memory().unwrap().memory.len(), 1);
}

#[tokio::test]
async fn retries_whole_invalid_response_and_reuses_only_verified_translations() {
    use crate::services::TermLibrary;
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let responses = [
            batch_reply(&["打开 %s", "保存 {other}"]),
            batch_reply(&["打开 %s", "<b>保存 {n}</b>"]),
            batch_reply(&["错误 %s", "保存 {n}"]),
            batch_reply(&["打开 %s", "保存 {n}"]),
        ];
        for response in ["", "not a JSON array"]
            .into_iter()
            .map(str::to_string)
            .chain(responses)
        {
            let request = serve_response(&listener, &response);
            let prompt = request["messages"][1]["content"].as_str().unwrap();
            let payload: serde_json::Value =
                serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
            assert_eq!(payload["entries"].as_array().unwrap().len(), 2);
        }
    });
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "旧译".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    translator.set_test_term_library(library);
    let inputs = [input("Open %s", None), input("Save {n}", None)];
    for (i, error) in ["AI响应为空", "ID", "{other}", "标签", "术语规则"]
        .iter()
        .enumerate()
    {
        let result = translator.translate_inputs(&inputs).await.unwrap_err();
        assert!(result.to_string().contains(error), "{result}");
        assert_eq!(translator.batch_stats.ai_translated, 0);
        assert_eq!(
            translator.get_token_stats().total_tokens,
            6 * (i as u32 + 1)
        );
    }
    let valid = translator.translate_inputs(&inputs).await.unwrap();
    assert!(
        valid
            .iter()
            .all(|item| item.source == TranslationSource::Ai)
    );
    server.join().unwrap();
    let reused = translator.translate_inputs(&inputs).await.unwrap();
    assert!(
        reused
            .iter()
            .all(|item| item.source == TranslationSource::Dedup)
    );
    assert_eq!(
        [
            reused[0].translation.as_str(),
            reused[1].translation.as_str()
        ],
        ["打开 %s", "保存 {n}"]
    );
    assert_eq!(translator.get_token_stats().total_tokens, 36);
}

#[tokio::test]
async fn batch_rejects_a_translation_with_a_changed_placeholder() {
    let (url, server) = serve_once(&batch_reply(&["打开 %s", "已保存 {other}"]));
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    let error = translator
        .translate_inputs(&[input("Open %s", None), input("Saved {name}", None)])
        .await
        .unwrap_err();
    server.join().unwrap();
    assert!(
        error
            .to_string()
            .contains("缺少 {name} ×1；多出 {other} ×1")
    );
    assert!(!error.error.is_retryable());
    assert_eq!(translator.batch_stats.ai_translated, 0);
    assert_eq!(translator.get_token_stats().total_tokens, 6);
}

#[tokio::test]
async fn batch_response_ids_restore_out_of_order_translations_and_reuse_them() {
    let inputs = [
        input("Open review panel", None),
        input("Close review panel", None),
    ];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        let request = serve_response(
            &listener,
            r#"[{"id":2,"translation":"关闭审阅面板"},{"id":1,"translation":"打开审阅面板"}]"#,
        );
        let prompt = request["messages"][1]["content"].as_str().unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        let entries = payload["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0]["id"], 1);
        assert_eq!(entries[1]["id"], 2);
    });
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    let translated = translator.translate_inputs(&inputs).await.unwrap();
    server.join().unwrap();
    assert_eq!(translated[0].translation, "打开审阅面板");
    assert_eq!(translated[1].translation, "关闭审阅面板");
    assert!(
        translated
            .iter()
            .all(|item| item.source == TranslationSource::Ai)
    );

    let reused = translator.translate_inputs(&inputs).await.unwrap();
    assert_eq!(reused[0].translation, "打开审阅面板");
    assert_eq!(reused[1].translation, "关闭审阅面板");
    assert!(
        reused
            .iter()
            .all(|item| item.source == TranslationSource::Dedup)
    );
    assert_eq!(translator.get_token_stats().total_tokens, 6);
}

#[tokio::test]
async fn malformed_batch_ids_do_not_poison_reuse_or_token_accounting() {
    let malformed = [
        r#"[{"id":1,"translation":"first"},{"id":1,"translation":"duplicate"}]"#,
        r#"[{"id":1,"translation":"first"}]"#,
        r#"[{"id":1,"translation":"first"},{"id":99,"translation":"unknown"}]"#,
        r#"["first","second"]"#,
        r#"[{"id":1,"translation":""},{"id":2,"translation":"second"}]"#,
    ];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        for response in malformed {
            let rejected_request = serve_response(&listener, response);
            let rejected_prompt = rejected_request["messages"][1]["content"].as_str().unwrap();
            let rejected_payload: serde_json::Value =
                serde_json::from_str(rejected_prompt.lines().last().unwrap()).unwrap();
            assert_eq!(rejected_payload["entries"].as_array().unwrap().len(), 2);

            let valid_request = serve_response(&listener, &batch_reply(&["opened", "closed"]));
            let valid_prompt = valid_request["messages"][1]["content"].as_str().unwrap();
            let valid_payload: serde_json::Value =
                serde_json::from_str(valid_prompt.lines().last().unwrap()).unwrap();
            assert_eq!(valid_payload["entries"].as_array().unwrap().len(), 2);
        }
    });
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    for case in 0..malformed.len() {
        let context = format!("case {case}");
        let inputs = [
            input("Open", Some(&context)),
            input("Close", Some(&context)),
        ];
        assert!(translator.translate_inputs(&inputs).await.is_err());
        assert_eq!(translator.batch_stats.ai_translated, 0);
        let valid = translator.translate_inputs(&inputs).await.unwrap();
        assert_eq!(valid[0].translation, "opened");
        assert_eq!(valid[1].translation, "closed");
        assert_eq!(valid[0].source, TranslationSource::Ai);
        assert_eq!(valid[1].source, TranslationSource::Ai);
        assert_eq!(translator.batch_stats.ai_translated, 2);
        let reused = translator.translate_inputs(&inputs).await.unwrap();
        assert_eq!(reused[0].translation, "opened");
        assert_eq!(reused[1].translation, "closed");
        assert!(
            reused
                .iter()
                .all(|item| item.source == TranslationSource::Dedup)
        );
    }
    server.join().unwrap();
    assert_eq!(translator.get_token_stats().total_tokens, 60);
}

#[tokio::test]
async fn batch_and_context_refinement_reject_structural_translation_errors() {
    for (source, invalid, valid) in [
        ("%lld", "丢失数值", "数值 %lld"),
        ("%s %d", "%d %s", "%s 和 %d"),
        ("<b>Open</b>", "打开", "<b>打开</b>"),
        ("{0}", "打开", "打开 {0}"),
    ] {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let invalid_reply = batch_reply(&[invalid]);
        let valid_reply = batch_reply(&[valid]);
        let server = std::thread::spawn(move || {
            serve_response(&listener, &invalid_reply);
            serve_response(&listener, &valid_reply);
        });
        let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
        assert!(
            translator
                .translate_inputs(&[input(source, None)])
                .await
                .is_err()
        );
        assert_eq!(translator.batch_stats.ai_translated, 0);
        assert_eq!(translator.get_token_stats().total_tokens, 6);

        let accepted = translator
            .translate_inputs(&[input(source, None)])
            .await
            .unwrap();
        server.join().unwrap();
        assert_eq!(accepted[0].translation, valid);
        assert_eq!(accepted[0].source, TranslationSource::Ai);
        let reused = translator
            .translate_inputs(&[input(source, None)])
            .await
            .unwrap();
        assert_eq!(reused[0].translation, valid);
        assert_eq!(reused[0].source, TranslationSource::Dedup);

        let (url, server) = serve_once(invalid);
        let mut refinement = AITranslator::for_test(url, Some("zh-CN"), None);
        assert!(
            refinement
                .translate_with_context_prompt(
                    input(source, Some("editor")),
                    "Refine this translation".into(),
                )
                .await
                .is_err(),
            "{source}: {invalid}"
        );
        server.join().unwrap();
        assert_eq!(refinement.get_token_stats().total_tokens, 6);
    }
}

#[tokio::test]
async fn caps_each_request_at_twenty_five_entries() {
    let cases: [&'static [usize]; 2] = [&[25], &[25, 1]];
    for expected_batches in cases {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        let server = std::thread::spawn(move || {
            expected_batches
                .iter()
                .map(|&size| {
                    let translations = vec!["翻译"; size];
                    let response = batch_reply(&translations);
                    let request = serve_response(&listener, &response);
                    let prompt = request["messages"][1]["content"].as_str().unwrap();
                    let payload: serde_json::Value =
                        serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap();
                    payload["entries"].as_array().unwrap().len()
                })
                .collect::<Vec<_>>()
        });
        let total = expected_batches.iter().sum();
        let inputs: Vec<_> = (0..total)
            .map(|index| input(&format!("Entry {index}"), None))
            .collect();
        let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
        let items = translator.translate_inputs(&inputs).await.unwrap();
        assert_eq!(items.len(), total);
        assert_eq!(server.join().unwrap(), expected_batches);
    }
}

#[tokio::test]
async fn empty_response_preserves_reported_usage() {
    let (url, server) = serve_once("");
    let mut config = register_test_provider();
    config.base_url = url;
    config.catalog_provider_id = None;
    let mut translator =
        AITranslator::new_with_config(config, false, None, Some("zh-CN".into())).unwrap();
    let error = translator
        .translate_inputs(&[input("Empty response usage probe", None)])
        .await
        .unwrap_err();
    server.join().unwrap();
    assert!(error.to_string().contains("AI响应为空"));
    assert_eq!(translator.get_token_stats().input_tokens, 4);
    assert_eq!(translator.get_token_stats().output_tokens, 2);
    assert_eq!(translator.get_token_stats().total_tokens, 6);
    assert_eq!(translator.get_token_stats().unpriced_requests, 1);
}

#[tokio::test]
async fn library_phrase_rules_are_sent_in_real_request_without_other_language_or_context() {
    use crate::services::term_library::TermLibrary;
    let (url, server) = serve_once(&batch_reply(&["打开文件"]));
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "旧译".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    library
        .add_term(
            "Open".into(),
            "開く".into(),
            "旧訳".into(),
            None,
            "ja".into(),
        )
        .unwrap();
    library
        .add_term(
            "Open".into(),
            "开放".into(),
            "旧译".into(),
            Some("adjective".into()),
            "zh-CN".into(),
        )
        .unwrap();
    library
        .update_style_summary("Japanese only style".into(), "ja".into(), None)
        .unwrap();
    let mut memory = TranslationMemory::new();
    memory.clear();
    memory.add_translation("Open file".into(), "过期译文".into(), Some("verb"), "zh-CN");
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), Some(memory));
    translator.set_test_term_library(library);
    let items = translator
        .translate_inputs(&[input("Open file", Some("verb"))])
        .await
        .unwrap();
    assert_eq!(items[0].translation, "打开文件");
    assert!(matches!(items[0].source, TranslationSource::Ai));
    let request = server.join().unwrap();
    let prompt = request["messages"][1]["content"].as_str().unwrap();
    let payload: serde_json::Value =
        serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap();
    assert_eq!(
        payload["entries"][0]["phrase_rules"],
        serde_json::json!([{"source":"Open","translation":"打开"}])
    );
    assert!(payload["entries"][0]["style_guidance"].is_null());
    assert!(!prompt.contains("Japanese only style"));
    assert!(!prompt.contains("開く"));
    assert!(!prompt.contains("开放"));
}

#[tokio::test]
async fn library_phrase_rules_ignore_placeholder_and_tag_names_but_keep_visible_matches() {
    use crate::services::term_library::TermLibrary;
    let (url, server) = serve_once(&batch_reply(&[
        "你好，{Player}！",
        r#"你好<icon id="Player"/>"#,
        "玩家：{Player}",
        "再见，{Player}！",
    ]));
    let mut library = TermLibrary::new();
    for (source, preferred) in [
        ("Player", "玩家"),
        ("Goodbye, {Player}!", "再见，{Player}！"),
    ] {
        library
            .add_term(
                source.into(),
                preferred.into(),
                String::new(),
                None,
                "zh-CN".into(),
            )
            .unwrap();
    }
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    translator.set_test_term_library(library);
    let items = translator
        .translate_inputs(&[
            input("Hello, {Player}!", None),
            input(r#"Hello<icon id="Player"/>"#, None),
            input("Player: {Player}", None),
            input("Goodbye, {Player}!", None),
        ])
        .await
        .unwrap();
    assert_eq!(items.len(), 4);
    let request = server.join().unwrap();
    let prompt = request["messages"][1]["content"].as_str().unwrap();
    let payload: serde_json::Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
    let entries = payload["entries"].as_array().unwrap();
    assert_eq!(entries[0]["phrase_rules"], serde_json::json!([]));
    assert_eq!(entries[1]["phrase_rules"], serde_json::json!([]));
    assert_eq!(
        entries[2]["phrase_rules"],
        serde_json::json!([{"source":"Player","translation":"玩家"}])
    );
    assert_eq!(
        entries[3]["phrase_rules"],
        serde_json::json!([{"source":"Goodbye, {Player}!","translation":"再见，{Player}！"}])
    );
}

#[tokio::test]
async fn library_rejects_ai_output_that_ignores_an_explicit_phrase_rule() {
    use crate::services::term_library::TermLibrary;
    let (url, server) = serve_once(&batch_reply(&["错误译法"]));
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "旧译".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    translator.set_test_term_library(library);
    let error = translator
        .translate_inputs(&[input("Open", None)])
        .await
        .unwrap_err();
    assert!(error.to_string().contains("术语规则"));
    assert!(!error.error.is_retryable());
    server.join().unwrap();
}

#[tokio::test]
async fn library_contextual_refinement_sends_and_validates_scoped_rules() {
    use crate::services::term_library::TermLibrary;
    let (url, server) = serve_once("打开");
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "旧译".into(),
            Some("verb".into()),
            "zh-CN".into(),
        )
        .unwrap();
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), None);
    translator.set_test_term_library(library);
    assert_eq!(
        translator
            .translate_with_context_prompt(
                input("Open", Some("verb")),
                "Refine this translation".into()
            )
            .await
            .unwrap(),
        "打开"
    );
    let request = server.join().unwrap();
    let prompt = request["messages"][1]["content"].as_str().unwrap();
    let payload: serde_json::Value = serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
    assert_eq!(
        payload["phrase_rules"],
        serde_json::json!([{"source":"Open","translation":"打开"}])
    );
    assert_eq!(payload["context"], "verb");
}

#[tokio::test]
async fn library_human_correction_is_the_first_persisted_translation_and_next_tm_hit() {
    use crate::services::translation_memory::ConfirmedTranslation;
    let (url, server) = serve_once(&batch_reply(&["错误"]));
    let mut memory = TranslationMemory::new();
    memory.clear();
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), Some(memory));
    translator
        .translate_inputs(&[input("Open", Some("verb"))])
        .await
        .unwrap();
    server.join().unwrap();
    assert_eq!(translator.get_translation_memory().unwrap().memory.len(), 0);
    assert_eq!(translator.batch_stats.tm_learned, 0);
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("tm.json");
    TranslationMemory::confirm(
        &path,
        vec![ConfirmedTranslation {
            source: "Open".into(),
            translation: "打开".into(),
            context: Some("verb".into()),
            language: "zh-CN".into(),
        }],
    )
    .unwrap();
    let mut confirmed = AITranslator::for_test(
        "http://127.0.0.1:1".into(),
        Some("zh-Hans"),
        Some(TranslationMemory::new_from_file(path).unwrap()),
    );
    let items = confirmed
        .translate_inputs(&[input("Open", Some("verb"))])
        .await
        .unwrap();
    assert_eq!(items[0].translation, "打开");
    assert!(matches!(items[0].source, TranslationSource::Tm));
}

#[tokio::test]
async fn real_http_deduplicates_only_equal_context_and_reports_sources() {
    register_test_provider();
    let (url, server) = serve_once(&batch_reply(&["打开", "开放"]));
    let mut tm = TranslationMemory::new();
    tm.clear();
    tm.add_translation("Save".into(), "保存".into(), None, "zh-CN");
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), Some(tm));
    let items = translator
        .translate_inputs(&[
            input("Open", Some("verb")),
            input("Open", Some("adjective")),
            input("Open", Some("verb")),
            input("Save", None),
        ])
        .await
        .unwrap();
    assert_eq!(
        items
            .iter()
            .map(|item| item.translation.as_str())
            .collect::<Vec<_>>(),
        ["打开", "开放", "打开", "保存"]
    );
    assert!(matches!(items[0].source, TranslationSource::Ai));
    assert!(matches!(items[2].source, TranslationSource::Dedup));
    assert!(matches!(items[3].source, TranslationSource::Tm));
    assert_eq!(translator.batch_stats.ai_translated, 2);
    assert_eq!(translator.batch_stats.deduplicated, 1);
    assert_eq!(translator.get_token_stats().total_tokens, 6);
    assert!(translator.get_token_stats().cost > 0.0);
    let request = server.join().unwrap();
    let prompt = request["messages"][1]["content"].as_str().unwrap();
    let payload: serde_json::Value =
        serde_json::from_str(prompt.split_once('\n').unwrap().1).unwrap();
    assert_eq!(payload["entries"].as_array().unwrap().len(), 2);
    assert_eq!(translator.batch_stats.tm_learned, 0);
    let memory = translator.get_translation_memory().unwrap();
    assert!(
        !memory
            .memory
            .contains_key(&memory_key("Open", Some("verb"), "zh-CN"))
    );
    assert_eq!(memory.memory.len(), 1);
}

#[tokio::test]
async fn missing_target_fails_before_request() {
    let mut translator = AITranslator::for_test("http://127.0.0.1:1".into(), None, None);
    assert!(
        translator
            .translate_inputs(&[input("Open", None)])
            .await
            .is_err()
    );
    assert!(translator.translate_inputs(&[]).await.unwrap().is_empty());
}

#[tokio::test]
async fn dropping_pending_http_future_cancels_without_retry() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let cancellation = tokio_util::sync::CancellationToken::new();
    let cancel_on_accept = cancellation.clone();
    let (release_tx, release_rx) = std::sync::mpsc::channel();
    let server = std::thread::spawn(move || {
        let (stream, _) = listener.accept().unwrap();
        cancel_on_accept.cancel();
        release_rx.recv_timeout(Duration::from_secs(5)).unwrap();
        drop(stream);
        listener.set_nonblocking(true).unwrap();
        assert!(listener.accept().is_err());
    });
    let mut translator = AITranslator::for_test(url, Some("en"), None);
    let inputs = [input("Hello", None)];
    let result = tokio::time::timeout(Duration::from_secs(2), async {
        tokio::select! {
            biased;
            _ = cancellation.cancelled() => true,
            _ = translator.translate_inputs(&inputs) => false,
        }
    })
    .await;
    release_tx.send(()).unwrap();
    server.join().unwrap();
    assert!(result.unwrap());
    assert_eq!(translator.batch_stats.ai_translated, 0);
}
