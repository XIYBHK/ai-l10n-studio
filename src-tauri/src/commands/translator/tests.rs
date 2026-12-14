#![allow(clippy::unwrap_used)]

use super::*;
use crate::services::BatchProgressEvent;
use crate::services::batch_progress_channel::TranslationSource;
use crate::services::tests::ai_translator_tests::{serve_once, serve_response};
use std::future::ready;
use std::net::TcpListener;
use std::sync::mpsc;
use tauri::ipc::Channel;

fn input(text: &str) -> TranslationInput {
    TranslationInput {
        text: text.into(),
        context: Some("menu".into()),
    }
}

fn collect_progress() -> (
    Channel<BatchProgressEvent>,
    mpsc::Receiver<BatchProgressEvent>,
) {
    let (tx, rx) = mpsc::channel();
    let channel = Channel::new(move |body| {
        tx.send(body.deserialize()?).unwrap();
        Ok(())
    });
    (channel, rx)
}

#[tokio::test]
async fn cached_batches_report_every_row_and_charge_once_per_task() {
    let inputs = vec![input("Open"); 100];
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        [
            r#"[{"id":1,"translation":"打开"}]"#,
            r#"[{"id":1,"translation":"开启"}]"#,
        ]
        .map(|reply| serve_response(&listener, reply))
    });

    for expected in ["打开", "开启"] {
        let (channel, rx) = collect_progress();
        let translator = AITranslator::for_test(url.clone(), Some("zh-CN"), None);
        let result = run_batch_task(&inputs, &channel, ready(Ok((translator, 10))))
            .await
            .unwrap();
        let events: Vec<_> = rx.try_iter().collect();
        assert!(!result.cancelled);
        assert_eq!(result.items.len(), 100);
        assert_eq!(events.len(), 11);
        for (batch, event) in events.iter().enumerate() {
            let ai = usize::from(batch > 0);
            let processed = batch * 10;
            assert_eq!(event.task_id, result.task_id);
            assert_eq!(event.total, 100);
            assert_eq!(event.stats.total, 100);
            assert_eq!(event.processed, processed);
            assert_eq!(event.items.len(), ai * 10);
            assert_eq!(event.stats.ai_translated, ai);
            assert_eq!(event.stats.deduplicated, processed - ai);
            assert_eq!(event.stats.tm_hits, 0);
            assert_eq!(event.stats.tm_learned, 0);
            assert_eq!(event.stats.token_stats.input_tokens, ai as u32 * 4);
            assert_eq!(event.stats.token_stats.output_tokens, ai as u32 * 2);
            assert_eq!(event.stats.token_stats.total_tokens, ai as u32 * 6);
            for (offset, item) in event.items.iter().enumerate() {
                let index = processed - event.items.len() + offset;
                assert_eq!(item.index, index);
                assert_eq!(item.translation, expected);
                let source = if index == 0 {
                    TranslationSource::Ai
                } else {
                    TranslationSource::Dedup
                };
                assert_eq!(item.source, source);
                let final_item = &result.items[index];
                assert_eq!(final_item.index, index);
                assert_eq!(final_item.translation, expected);
                assert_eq!(final_item.source, source);
            }
        }
        assert_eq!(
            serde_json::to_value(&result.stats).unwrap(),
            serde_json::to_value(&events.last().unwrap().stats).unwrap()
        );
    }
    for request in server.join().unwrap() {
        let prompt = request["messages"][1]["content"].as_str().unwrap();
        let payload: serde_json::Value =
            serde_json::from_str(prompt.lines().last().unwrap()).unwrap();
        let entries = payload["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 1);
        assert_eq!(entries[0]["text"], "Open");
        assert_eq!(entries[0]["context"], "menu");
    }
}

#[tokio::test]
async fn announces_task_before_loading_configuration() {
    let (channel, rx) = collect_progress();
    let setup = async move {
        let initial = rx.try_recv().unwrap();
        assert_eq!(initial.processed, 0);
        assert_eq!(initial.total, 1);
        assert!(initial.items.is_empty());
        Err(AppError::config("test setup failed"))
    };
    let result = run_batch_task(&[input("Open")], &channel, setup).await;
    assert!(
        result
            .unwrap_err()
            .to_string()
            .contains("test setup failed")
    );
}

#[tokio::test]
async fn cancellation_takes_priority_over_a_ready_cache_hit() {
    let (url, server) = serve_once(r#"[{"id":1,"translation":"打开"}]"#);
    let translator = AITranslator::for_test(url, Some("zh-CN"), None);
    let channel = Channel::new(|body| {
        let event: BatchProgressEvent = body.deserialize()?;
        if event.processed == 10 {
            assert!(cancel_translation(event.task_id).unwrap());
        }
        Ok(())
    });
    let result = run_batch_task(
        &vec![input("Open"); 20],
        &channel,
        ready(Ok((translator, 10))),
    )
    .await
    .unwrap();
    assert!(result.cancelled);
    assert_eq!(result.items.len(), 10);
    assert_eq!(result.stats.total, 20);
    assert_eq!(result.stats.ai_translated, 1);
    assert_eq!(result.stats.deduplicated, 9);
    assert_eq!(result.stats.token_stats.total_tokens, 6);
    server.join().unwrap();
}

#[tokio::test]
async fn failed_batch_reports_usage_without_delivering_unverified_rows() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        serve_response(&listener, r#"[{"id":1,"translation":"打开"}]"#);
        serve_response(&listener, "[]");
    });
    let (channel, rx) = collect_progress();
    let translator = AITranslator::for_test(url, Some("zh-CN"), None);
    let inputs = [input("Open"), input("Open"), input("Close")];
    let result = run_batch_task(&inputs, &channel, ready(Ok((translator, 1))))
        .await
        .unwrap();
    let interrupted = result.failure.unwrap();
    assert!(interrupted.reason.contains("翻译数量不匹配"));
    assert_eq!((interrupted.batch_start, interrupted.batch_end), (2, 3));
    assert!(interrupted.failed_indices.is_empty());
    assert_eq!(result.items.len(), 2);
    let events: Vec<_> = rx.try_iter().collect();
    let processed: Vec<_> = events.iter().map(|event| event.processed).collect();
    assert_eq!(processed, [0, 1, 2, 2]);
    let failure = events.last().unwrap();
    assert!(failure.items.is_empty());
    assert_eq!(failure.stats.total, 3);
    assert_eq!(failure.stats.ai_translated, 1);
    assert_eq!(failure.stats.deduplicated, 1);
    assert_eq!(failure.stats.token_stats.total_tokens, 12);
    server.join().unwrap();
}

#[tokio::test]
async fn validation_failure_maps_after_dedup_and_memory_without_guessing_the_model_id() {
    use crate::services::TranslationMemory;

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let server = std::thread::spawn(move || {
        serve_response(&listener, r#"[{"id":1,"translation":"打开"}]"#);
        serve_response(&listener, r#"[{"id":1,"translation":"收集资源"}]"#);
    });
    let mut memory = TranslationMemory::new();
    memory.clear();
    memory.add_translation("Old entry".into(), "旧条目".into(), Some("menu"), "zh-CN");
    let translator = AITranslator::for_test(url, Some("zh-CN"), Some(memory));
    let inputs = [
        input("Open"),
        input("Open"),
        input("Open"),
        input("Old entry"),
        input("Collect {Count}"),
        input("Collect {Count}"),
        input("Not started"),
    ];
    let (channel, _events) = collect_progress();
    let result = run_batch_task(&inputs, &channel, ready(Ok((translator, 3))))
        .await
        .unwrap();
    let failure = result.failure.unwrap();
    assert_eq!((failure.batch_start, failure.batch_end), (3, 6));
    assert_eq!(failure.failed_indices, [4, 5]);
    assert!(failure.reason.contains("{Count}"));
    assert_eq!(result.items.len(), 3);
    assert_eq!(result.stats.token_stats.total_tokens, 12);
    server.join().unwrap();
}
