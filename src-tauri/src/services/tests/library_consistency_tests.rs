#![allow(clippy::unwrap_used, clippy::expect_used)]

use super::{ConfirmedTranslation, TranslationMemory, memory_key};
use crate::error::AppError;
use crate::services::term_library::{TermGuidance, TermIndex, TermLibrary};
use std::sync::{Arc, Barrier};

fn pair(
    source: &str,
    translation: &str,
    context: Option<&str>,
    language: &str,
) -> ConfirmedTranslation {
    ConfirmedTranslation {
        source: source.into(),
        translation: translation.into(),
        context: context.map(str::to_string),
        language: language.into(),
    }
}

#[tokio::test]
async fn invalid_legacy_memory_falls_back_to_ai_before_reuse() {
    use crate::services::{
        AITranslator,
        batch_progress_channel::{TranslationInput, TranslationSource},
        tests::ai_translator_tests::serve_once,
    };
    let source = "<b>Sign in to audit</b>";
    let fixed = "<b>登录审查</b>";
    let mut memory = TranslationMemory::new();
    memory.add_translation(source.into(), "登录审查".into(), None, "zh-CN");
    let (url, server) = serve_once(&serde_json::json!([{"id":1,"translation":fixed}]).to_string());
    let mut translator = AITranslator::for_test(url, Some("zh-CN"), Some(memory));
    let inputs = [TranslationInput {
        text: source.into(),
        context: None,
    }];
    let first = translator.translate_inputs(&inputs).await.unwrap();
    assert_eq!(first[0].translation, fixed);
    assert_eq!(first[0].source, TranslationSource::Ai);
    assert_eq!(translator.batch_stats.tm_hits, 0);
    server.join().unwrap();
    let reused = translator.translate_inputs(&inputs).await.unwrap();
    assert_eq!(reused[0].translation, fixed);
    assert_eq!(reused[0].source, TranslationSource::Dedup);
    assert_eq!(translator.get_token_stats().total_tokens, 6);
}

#[test]
fn manual_confirmation_updates_exact_key_and_rejects_conflicting_batch() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    TranslationMemory::confirm(&path, vec![pair("Open", "错误", Some("verb"), "zh-CN")]).unwrap();
    assert_eq!(
        TranslationMemory::confirm(&path, vec![pair("Open", "打开", Some("verb"), "zh-Hans")])
            .unwrap(),
        1
    );
    let mut memory = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(
        memory
            .get_translation("Open", Some("verb"), "zh-CN")
            .as_deref(),
        Some("打开")
    );
    assert!(
        memory
            .get_translation("Open", Some("adjective"), "zh-CN")
            .is_none()
    );
    assert!(memory.get_translation("Open", Some("verb"), "ja").is_none());
    let before = std::fs::read(&path).unwrap();
    assert!(
        TranslationMemory::confirm(
            &path,
            vec![pair("a", "one", None, "en"), pair("a", "two", None, "en")]
        )
        .is_err()
    );
    assert_eq!(std::fs::read(&path).unwrap(), before);
}

#[test]
fn structural_rejection_keeps_the_entire_confirmation_and_its_base_unchanged() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    TranslationMemory::confirm(&path, vec![pair("Saved", "已保存", None, "zh-CN")]).unwrap();
    let mut manager = super::LibraryState::default();
    let before = manager.read_manager(&path).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    let source = "<b>Sign in to audit</b>";
    let bad = || pair(source, "登录审计", None, "zh-CN");

    for (pairs, position) in [
        (vec![bad()], 1),
        (
            vec![
                pair("Allowed", "合法", None, "zh-CN"),
                bad(),
                pair("Save {0}", "保存", None, "zh-CN"),
            ],
            2,
        ),
    ] {
        let message = TranslationMemory::confirm(&path, pairs)
            .unwrap_err()
            .to_string();
        assert!(message.contains(&format!("第 {position} 项「{source}」")));
        assert!(message.contains("标签") && message.contains("未写入翻译记忆库"));
        if position == 2 {
            assert!(message.contains("第 3 项「Save {0}」") && message.contains("缺少 {0}"));
        }
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
        let current = manager.read_manager(&path).unwrap();
        assert_eq!(current.content_base, before.content_base);
        assert_eq!(current.data.revision, before.data.revision);
        assert_eq!(current.data.memory, before.data.memory);
    }

    let fixed = "<b>登录审计</b>";
    assert_eq!(
        TranslationMemory::confirm(&path, vec![pair(source, fixed, None, "zh-CN")]).unwrap(),
        1
    );
    let after = manager.read_manager(&path).unwrap();
    assert_ne!(after.content_base, before.content_base);
    assert_eq!(after.data.revision, before.data.revision + 1);
    assert_eq!(after.data.memory.len(), before.data.memory.len() + 1);
    assert_eq!(after.data.memory[&memory_key(source, None, "zh-CN")], fixed);
}

#[test]
fn legacy_bad_translations_can_be_repaired_but_not_reused_or_reintroduced() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let source = "<b>Sign in to audit</b>";
    let key = memory_key(source, None, "fr");
    let mut fixture = TranslationMemory::new();
    fixture.clear();
    fixture.memory.insert(key.clone(), "Ancienne".into());
    std::fs::write(&path, serde_json::to_vec(&fixture).unwrap()).unwrap();

    let mut state = super::LibraryState::default();
    let mut draft = state.read_manager(&path).unwrap();
    assert_eq!(draft.data.memory[&key], "Ancienne");
    let mut lookup = TranslationMemory::new_from_file(&path).unwrap();
    assert!(lookup.get_translation(source, None, "fr").is_none());
    assert_eq!((lookup.stats.hits, lookup.stats.misses), (0, 1));

    draft
        .data
        .memory
        .insert(memory_key("Other", None, "fr"), "Autre".into());
    let saved = state.replace(&path, draft).unwrap();
    let bytes = std::fs::read(&path).unwrap();
    // Both editing the old bad key and adding a new bad key must pass the same check.
    for candidate in [key.clone(), memory_key("<b>New</b>", None, "fr")] {
        let mut invalid = saved.clone();
        invalid.data.memory.insert(candidate, "Invalide".into());
        assert!(
            state
                .replace(&path, invalid)
                .unwrap_err()
                .to_string()
                .contains("标签")
        );
        assert_eq!(std::fs::read(&path).unwrap(), bytes);
    }
    let mut fixed = saved;
    fixed.data.memory.insert(key, "<b>Corrigée</b>".into());
    let mut latest = state.replace(&path, fixed).unwrap().data;
    assert_eq!(
        latest.get_translation(source, None, "fr").as_deref(),
        Some("<b>Corrigée</b>")
    );
    assert_eq!(latest.stats.hits, 1);
}

#[test]
fn memory_concurrent_confirmation_never_loses_a_writer() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    let barrier = Arc::new(Barrier::new(12));
    let workers: Vec<_> = (0..12)
        .map(|index| {
            let barrier = Arc::clone(&barrier);
            let path = path.clone();
            std::thread::spawn(move || {
                barrier.wait();
                TranslationMemory::confirm(
                    &path,
                    vec![pair(
                        &format!("source{index}"),
                        &format!("target{index}"),
                        None,
                        "en",
                    )],
                )
                .unwrap();
            })
        })
        .collect();
    for worker in workers {
        worker.join().unwrap();
    }
    let memory = TranslationMemory::new_from_file(&path).unwrap();
    for index in 0..12 {
        assert_eq!(
            memory
                .memory
                .get(&memory_key(&format!("source{index}"), None, "en")),
            Some(&format!("target{index}"))
        );
    }
    assert_eq!(memory.revision, 12);
    assert_eq!(memory.stats.total_entries, memory.memory.len());
}

#[test]
fn hot_confirmation_only_validates_new_keys_at_each_library_size() {
    use super::{FULL_VALIDATIONS, LibraryState};
    use std::time::Instant;

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    for size in [1_000, 10_000, 50_000] {
        let mut fixture = TranslationMemory::new();
        fixture.clear();
        fixture.memory = (0..size)
            .map(|i| {
                (
                    memory_key(&format!("entry {i}"), None, "en"),
                    format!("translation {i}"),
                )
            })
            .collect();
        std::fs::write(&path, serde_json::to_vec_pretty(&fixture).unwrap()).unwrap();
        drop(fixture);

        let mut state = LibraryState::default();
        let initial_passes = FULL_VALIDATIONS.get();
        let started = Instant::now();
        state
            .confirm(
                &path,
                [(memory_key("first", None, "en"), "one".into())].into(),
            )
            .unwrap();
        let cold = started.elapsed();
        assert_eq!(FULL_VALIDATIONS.get(), initial_passes + 1);

        let started = Instant::now();
        state
            .confirm(
                &path,
                [(memory_key("second", None, "en"), "two".into())].into(),
            )
            .unwrap();
        let hot = started.elapsed();
        assert_eq!(FULL_VALIDATIONS.get(), initial_passes + 1);
        let stored: TranslationMemory =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(stored.revision, 2);
        assert_eq!(stored.memory.len(), size + 2);
        assert_eq!(stored.stats.total_entries, size + 2);
        eprintln!("entries={size} cold_confirm={cold:?} hot_confirm={hot:?}");
    }
}

#[test]
fn confirming_distinct_pairs_and_aliases_commits_one_revision() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let count = TranslationMemory::confirm(
        &path,
        vec![
            pair("Accept", "接受", Some("dialog"), "zh-CN"),
            pair("Accept", "接受", Some("dialog"), "zh-Hans"),
            pair("Reject", "拒绝", Some("dialog"), "zh-CN"),
        ],
    )
    .unwrap();
    assert_eq!(count, 2);
    let stored = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(stored.revision, 1);
    assert_eq!(
        stored.memory[&memory_key("Accept", Some("dialog"), "zh-CN")],
        "接受"
    );
    assert_eq!(
        stored.memory[&memory_key("Reject", Some("dialog"), "zh-CN")],
        "拒绝"
    );
    let mut files: Vec<_> = std::fs::read_dir(dir.path())
        .unwrap()
        .map(|entry| entry.unwrap().file_name())
        .collect();
    files.sort();
    assert_eq!(files, ["memory.json", "memory.json.lock"]);
}

#[test]
fn memory_writers_lock_a_stable_file_across_atomic_replacements() {
    use std::fs::{File, TryLockError};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let lock_path = dir.path().join("memory.json.lock");
    TranslationMemory::confirm(&path, vec![pair("old", "original", None, "en")]).unwrap();
    let second = File::options()
        .read(true)
        .write(true)
        .open(&lock_path)
        .unwrap();
    TranslationMemory::transaction(&path, |draft| {
        assert!(matches!(second.try_lock(), Err(TryLockError::WouldBlock)));
        draft
            .memory
            .insert(memory_key("new", None, "en"), "next".into());
        Ok(())
    })
    .unwrap();
    second.try_lock().unwrap();
    let another = File::options()
        .read(true)
        .write(true)
        .open(lock_path)
        .unwrap();
    assert!(matches!(another.try_lock(), Err(TryLockError::WouldBlock)));
    second.unlock().unwrap();
    another.try_lock().unwrap();
    assert_eq!(TranslationMemory::new_from_file(&path).unwrap().revision, 2);
}

#[test]
fn background_reads_and_repeated_saves_keep_a_managers_issued_base() {
    use super::LibraryState;
    use parking_lot::RwLock;
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let state = RwLock::new(LibraryState::default());
    let key = memory_key("label", None, "en");
    state
        .write()
        .confirm(&path, [(key.clone(), "first".into())].into())
        .unwrap();
    let stale = state.write().read_manager(&path).unwrap();
    let external = std::fs::read_to_string(&path)
        .unwrap()
        .replace("first", "other");
    std::fs::write(&path, &external).unwrap();
    let background = LibraryState::read_shared(&state, &path).unwrap();
    assert_eq!(background.revision, stale.data.revision);
    assert_eq!(background.memory[&key], "other");
    for _ in 0..2 {
        let mut store = state.write();
        let save = store.replace(&path, stale.clone());
        assert!(matches!(save, Err(AppError::Validation(_))));
        assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
    }
    let mut refreshed = state.write().read_manager(&path).unwrap();
    assert_eq!(refreshed.data.revision, stale.data.revision);
    assert_eq!(refreshed.data.memory[&key], "other");
    refreshed.data.memory.insert(key.clone(), "accepted".into());
    state.write().replace(&path, refreshed).unwrap();

    // A confirmation merges into the latest file even if there is an outstanding manager draft.
    let saved = state.write().read_manager(&path).unwrap();
    let external = std::fs::read_to_string(&path)
        .unwrap()
        .replace("accepted", "external");
    std::fs::write(&path, &external).unwrap();
    assert!(state.write().replace(&path, saved.clone()).is_err());
    let second = memory_key("second", None, "en");
    state
        .write()
        .confirm(&path, [(second.clone(), "merged".into())].into())
        .unwrap();
    let latest = LibraryState::read_shared(&state, &path).unwrap();
    assert_eq!(latest.memory[&key], "external");
    assert_eq!(latest.memory[&second], "merged");
    assert_eq!(latest.revision, saved.data.revision + 1);
}

#[test]
fn stale_content_base_is_rejected_after_reopening_the_same_revision() {
    use super::{LibraryState, TranslationMemorySnapshot};

    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let alpha = memory_key("Alpha", None, "en");
    let beta = memory_key("Beta", None, "en");
    let mut fixture = TranslationMemory::new();
    fixture.revision = 7;
    fixture.memory = [(alpha.clone(), "OLD".into()), (beta.clone(), "ONE".into())].into();
    let original = serde_json::to_string_pretty(&fixture).unwrap();
    std::fs::write(&path, &original).unwrap();

    let mut state = LibraryState::default();
    let mut stale = state.read_manager(&path).unwrap();
    assert_eq!(
        state.read_manager(&path).unwrap().content_base,
        stale.content_base
    );
    let external = original.replace("OLD", "NEW");
    assert_eq!(external.len(), original.len());
    std::fs::write(&path, &external).unwrap();
    let mut fresh = state.read_manager(&path).unwrap();
    assert_eq!(fresh.data.revision, 7);
    assert_eq!(fresh.data.memory[&alpha], "NEW");
    assert_ne!(fresh.content_base, stale.content_base);

    stale.data.memory.insert(beta.clone(), "TWO".into());
    let failure = state.replace(&path, stale).unwrap_err();
    assert!(matches!(failure, AppError::Validation(_)));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
    assert!(serde_json::from_str::<TranslationMemorySnapshot>(&external).is_err());
    let mut wrong_revision = fresh.clone();
    wrong_revision.data.revision -= 1;
    assert!(matches!(
        state.replace(&path, wrong_revision),
        Err(AppError::Validation(_))
    ));
    assert_eq!(std::fs::read_to_string(&path).unwrap(), external);
    fresh.data.memory.insert(beta.clone(), "TWO".into());
    let saved = state.replace(&path, fresh.clone()).unwrap();
    assert_eq!(saved.data.revision, 8);
    assert_ne!(saved.content_base, fresh.content_base);
    let disk: serde_json::Value =
        serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
    assert_eq!(disk, serde_json::to_value(&saved.data).unwrap());
    assert_eq!(disk["memory"][&alpha], "NEW");
    assert_eq!(disk["memory"][&beta], "TWO");
    assert_eq!(
        state.read_manager(&path).unwrap().content_base,
        saved.content_base
    );
}

#[test]
fn external_edits_with_unchanged_size_revision_and_timestamp_are_revalidated() {
    use super::{FULL_VALIDATIONS, LibraryState};
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    let mut state = LibraryState::default();
    let seed = memory_key("seed", None, "en");
    state
        .confirm(&path, [(seed.clone(), "local!".into())].into())
        .unwrap();
    let edit = |from: &str, to: &str| {
        let original = std::fs::read_to_string(&path).unwrap();
        let changed = original.replace(from, to);
        assert_ne!(original, changed);
        assert_eq!(original.len(), changed.len());
        let modified = path.metadata().unwrap().modified().unwrap();
        std::fs::write(&path, &changed).unwrap();
        std::fs::File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_modified(modified)
            .unwrap();
        assert_eq!(path.metadata().unwrap().modified().unwrap(), modified);
        changed
    };
    let scans = FULL_VALIDATIONS.get();
    edit("local!", "remote");
    state
        .confirm(
            &path,
            [(memory_key("new", None, "en"), "new".into())].into(),
        )
        .unwrap();
    assert_eq!(FULL_VALIDATIONS.get(), scans + 1);
    let stored: TranslationMemory = serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
    assert_eq!(stored.memory[&seed], "remote");
    assert_eq!(stored.revision, 2);

    let invalid = edit("seed", "    ");
    assert!(matches!(
        state.confirm(
            &path,
            [(memory_key("next", None, "en"), "next".into())].into()
        ),
        Err(AppError::Validation(_))
    ));
    assert_eq!(FULL_VALIDATIONS.get(), scans + 2);
    assert_eq!(std::fs::read_to_string(&path).unwrap(), invalid);
}

#[test]
fn external_writer_during_transaction_keeps_its_bytes_and_rejects_stale_draft() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("memory.json");
    TranslationMemory::confirm(&path, vec![pair("seed", "first", None, "en")]).unwrap();
    let saved = TranslationMemory::new_from_file(&path).unwrap();
    let mut external = saved.clone();
    external.revision += 1;
    let seed = memory_key("seed", None, "en");
    external.memory.insert(seed.clone(), "external".into());
    let bytes = serde_json::to_vec_pretty(&external).unwrap();
    let mut state = super::LibraryState::default();
    let base = state.read_manager(&path).unwrap();
    let result = state.commit(&path, Some((saved.revision, &base.content_base)), |draft| {
        draft.memory.insert(seed.clone(), "discarded".into());
        std::fs::write(&path, &bytes)?;
        Ok(())
    });
    assert!(matches!(result, Err(AppError::Validation(_))));
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    assert!(matches!(
        saved.save_to_file(&path),
        Err(AppError::Validation(_))
    ));
    TranslationMemory::confirm(&path, vec![pair("new", "next", None, "en")]).unwrap();
    let latest = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(latest.memory[&seed], "external");
    assert_eq!(latest.revision, external.revision + 1);
}

#[test]
fn manager_rejects_stale_snapshot_and_returns_new_revision() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    let mut draft = TranslationMemory::new_from_file(&path).unwrap();
    draft.clear();
    let saved = draft.save_to_file(&path).unwrap();
    assert_eq!(saved.revision, 1);
    TranslationMemory::confirm(&path, vec![pair("Open", "打开", None, "zh-CN")]).unwrap();
    assert!(matches!(
        saved.save_to_file(&path),
        Err(AppError::Validation(_))
    ));
    let memory = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(memory.memory.len(), 1);
    assert_eq!(memory.revision, 2);
}

#[test]
fn failed_write_and_invalid_confirmation_preserve_existing_file() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    let memory = TranslationMemory::new().save_to_file(&path).unwrap();
    let before = std::fs::read(&path).unwrap();
    let mut invalid = memory.clone();
    invalid.memory.insert("invalid-key".into(), "x".into());
    assert!(invalid.save_to_file(&path).is_err());
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let blocked_parent = temp.path().join("file-instead-of-directory");
    std::fs::write(&blocked_parent, "keep").unwrap();
    assert!(
        TranslationMemory::confirm(
            blocked_parent.join("memory.json"),
            vec![pair("a", "b", None, "en")]
        )
        .is_err()
    );
    assert_eq!(std::fs::read_to_string(blocked_parent).unwrap(), "keep");
}

#[test]
fn builtin_merge_transaction_refreshes_metadata_and_keeps_user_values() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    let mut memory = TranslationMemory::new();
    memory.clear();
    memory.add_translation("Open".into(), "用户译法".into(), None, "zh-CN");
    let first = memory.save_to_file(&path).unwrap();
    let (merged, ()) = TranslationMemory::transaction(&path, |memory| {
        for (key, value) in super::get_builtin_memory() {
            memory.memory.entry(key).or_insert(value);
        }
        Ok(())
    })
    .unwrap();
    assert!(merged.last_updated >= first.last_updated);
    assert_eq!(merged.revision, first.revision + 1);
    assert_eq!(merged.stats.total_entries, merged.memory.len());
    assert_eq!(
        merged.memory[&memory_key("Open", None, "zh-CN")],
        "用户译法"
    );
}

#[test]
fn term_identity_update_and_delete_use_language_and_context() {
    let mut library = TermLibrary::new();
    for (context, language, translation) in [
        (Some("verb"), "zh-CN", "打开"),
        (Some("adj"), "zh-CN", "开放"),
        (Some("verb"), "ja", "開く"),
    ] {
        library
            .add_term(
                "Open".into(),
                translation.into(),
                "old".into(),
                context.map(str::to_string),
                language.into(),
            )
            .unwrap();
    }
    library
        .add_term(
            "Open".into(),
            "开启".into(),
            "new AI".into(),
            Some("verb".into()),
            "zh-Hans".into(),
        )
        .unwrap();
    assert_eq!(library.terms.len(), 3);
    let term = &library.terms[0];
    assert_eq!(term.user_translation, "开启");
    assert_eq!(term.ai_translation, "new AI");
    assert_eq!(term.language, "zh-Hans");
    assert_eq!(term.frequency, 2);
    library.remove_term("Open", Some("verb"), "zh-CN").unwrap();
    assert_eq!(library.terms.len(), 2);
    assert!(library.terms.iter().any(|term| term.language == "ja"));
    assert!(library.remove_term("Open", None, "zh-CN").is_err());
}

#[test]
fn term_writer_serializes_across_processes() {
    use std::process::Command;
    const CHILD: &str = "L10N_TEST_TERM_WRITER";
    if let Some(directory) = std::env::var_os(CHILD) {
        let directory = std::path::PathBuf::from(directory);
        std::fs::write(directory.join("started"), "").unwrap();
        TermLibrary::transaction(directory.join("terms.json"), None, |library| {
            library.add_term("child".into(), "B".into(), String::new(), None, "en".into())
        })
        .unwrap();
        return;
    }
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("terms.json");
    let (library, mut child) = TermLibrary::transaction(&path, None, |library| {
        let mut child = Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                concat!(module_path!(), "::term_writer_serializes_across_processes")
                    .split_once("::")
                    .unwrap()
                    .1,
            ])
            .env(CHILD, dir.path())
            .spawn()
            .unwrap();
        for _ in 0..500 {
            if dir.path().join("started").exists() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(10));
        }
        assert!(dir.path().join("started").exists());
        std::thread::sleep(std::time::Duration::from_millis(100));
        assert!(child.try_wait().unwrap().is_none());
        library.add_term(
            "parent".into(),
            "A".into(),
            String::new(),
            None,
            "en".into(),
        )?;
        Ok(child)
    })
    .unwrap();
    assert_eq!(library.revision, 1);
    assert!(child.wait().unwrap().success());
    let loaded = TermLibrary::load_from_file(path).unwrap();
    assert_eq!((loaded.revision, loaded.terms.len()), (2, 2));
}

#[test]
fn term_concurrent_updates_and_summary_conflict_do_not_lose_data() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("terms.json");
    let stale = TermLibrary::load_from_file(&path).unwrap();
    let barrier = Arc::new(Barrier::new(10));
    let workers: Vec<_> = (0..10)
        .map(|index| {
            let barrier = Arc::clone(&barrier);
            let path = path.clone();
            std::thread::spawn(move || {
                barrier.wait();
                TermLibrary::transaction(path, None, |library| {
                    library.add_term(
                        format!("s{index}"),
                        format!("t{index}"),
                        "old".into(),
                        None,
                        "en".into(),
                    )
                })
                .unwrap();
            })
        })
        .collect();
    for worker in workers {
        worker.join().unwrap();
    }
    assert!(
        TermLibrary::transaction(&path, Some(stale.revision), |library| library
            .update_style_summary("stale".into(), "en".into(), None))
        .is_err()
    );
    let loaded = TermLibrary::load_from_file(&path).unwrap();
    assert_eq!(loaded.terms.len(), 10);
    assert_eq!(loaded.metadata.total_terms, 10);
    assert_eq!(loaded.revision, 10);
    assert!(loaded.style_summary.is_none());
}

fn guidance(
    library: &TermLibrary,
    source: &str,
    context: Option<&str>,
    target: &str,
) -> TermGuidance {
    TermIndex::new(library.clone(), target).guidance(source, context)
}

#[test]
fn phrase_rules_filter_language_context_and_identifier_boundaries() {
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "old".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    library
        .add_term(
            "Open".into(),
            "开放".into(),
            "old".into(),
            Some("adjective".into()),
            "zh-CN".into(),
        )
        .unwrap();
    library
        .add_term(
            "Open".into(),
            "開く".into(),
            "old".into(),
            None,
            "ja".into(),
        )
        .unwrap();
    assert_eq!(
        guidance(&library, "Open file", None, "zh-Hans").rules[0].translation,
        "打开"
    );
    let specific = guidance(&library, "Open world", Some("adjective"), "zh-CN").rules;
    assert_eq!(specific.len(), 1);
    assert_eq!(specific[0].translation, "开放");
    assert!(
        guidance(&library, "Opens _Open OpenGL", None, "zh-CN")
            .rules
            .is_empty()
    );
    assert!(guidance(&library, "Open file", None, "fr").rules.is_empty());
}

#[test]
fn style_is_scoped_invalidated_and_never_underflows_after_deletion() {
    let mut library = TermLibrary::new();
    library
        .add_term(
            "Open".into(),
            "打开".into(),
            "old".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    library
        .add_term(
            "Save".into(),
            "保存".into(),
            "old".into(),
            None,
            "zh-CN".into(),
        )
        .unwrap();
    library
        .add_term(
            "JapaneseOnly".into(),
            "日本語".into(),
            "old".into(),
            None,
            "ja".into(),
        )
        .unwrap();
    let prompt = library.build_analysis_prompt("zh-CN", None).unwrap();
    assert!(!prompt.contains("JapaneseOnly"));
    library
        .update_style_summary("Chinese style".into(), "zh-CN".into(), None)
        .unwrap();
    assert!(guidance(&library, "", None, "ja").style.is_none());
    assert!(guidance(&library, "", None, "zh-Hans").style.is_some());
    let index = TermIndex::new(library.clone(), "zh-Hans");
    let first = index.guidance("Open", Some("menu")).style.unwrap();
    let second = index.guidance("Save", None).style.unwrap();
    assert!(Arc::ptr_eq(&first, &second));
    library.metadata.terms_at_last_summary = usize::MAX;
    library.remove_term("Open", None, "zh-CN").unwrap();
    assert!(library.style_summary.is_none());
    assert!(library.should_update_style_summary("zh-CN", None));
}

#[test]
fn phrase_rules_resolve_po_context_with_comments_and_plural_metadata() {
    let mut library = TermLibrary::new();
    for (context, language, translation) in [
        (None, "zh-CN", "打开"),
        (Some("menu"), "zh-CN", "开启"),
        (Some("menu"), "ja", "開く"),
    ] {
        library
            .add_term(
                "Open".into(),
                translation.into(),
                "old".into(),
                context.map(str::to_string),
                language.into(),
            )
            .unwrap();
    }
    library
        .update_style_summary("Menu style".into(), "zh-CN".into(), Some("menu".into()))
        .unwrap();
    for context in [
        r#"["menu",["Toolbar action"]]"#,
        r#"["menu",["Toolbar action"],"Open","Open files",0,"nplurals=1; plural=0;"]"#,
    ] {
        let matched = guidance(&library, "Open files", Some(context), "zh_CN");
        assert_eq!(matched.rules.len(), 1);
        assert_eq!(matched.rules[0].translation, "开启");
        assert!(matched.style.is_some());
        assert!(
            guidance(&library, "Open files", Some(context), "ja")
                .style
                .is_none()
        );
    }
    assert_eq!(
        guidance(&library, "Open", Some(r#"["other",[]]"#), "zh_CN").rules[0].translation,
        "打开"
    );
}

#[test]
fn phrase_rules_prioritize_exact_po_envelope_then_msgctxt_then_global() {
    let envelope = r#"["menu",["Toolbar action"]]"#;
    let plural_envelope =
        r#"["menu",["Toolbar action"],"Open","Open files",0,"nplurals=1; plural=0;"]"#;
    let scopes = [
        (None, "打开"),
        (Some("menu"), "开启"),
        (Some(envelope), "打开菜单"),
        (Some(plural_envelope), "开启菜单"),
    ];
    for reverse in [false, true] {
        let mut library = TermLibrary::new();
        let mut ordered = scopes.to_vec();
        if reverse {
            ordered.reverse();
        }
        for (context, translation) in ordered {
            library
                .add_term(
                    "Open".into(),
                    translation.into(),
                    "old".into(),
                    context.map(str::to_string),
                    "zh-CN".into(),
                )
                .unwrap();
        }
        for (context, expected) in [
            (Some(envelope), "打开菜单"),
            (Some(plural_envelope), "开启菜单"),
            (Some(r#"["menu",["Other comment"]]"#), "开启"),
            (Some("menu"), "开启"),
            (Some(r#"["other",[]]"#), "打开"),
            (None, "打开"),
        ] {
            for source in ["Open", "Open files"] {
                let rules = guidance(&library, source, context, "zh_CN").rules;
                assert_eq!(rules.len(), 1, "source={source}, context={context:?}");
                assert_eq!(rules[0].translation, expected);
            }
        }
    }
}

#[test]
fn longer_phrase_rules_override_only_the_occurrences_they_cover() {
    let mut library = TermLibrary::new();
    for (source, translation) in [("Open", "打开"), ("Open file", "载入文件")] {
        library
            .add_term(
                source.into(),
                translation.into(),
                "old".into(),
                None,
                "zh-CN".into(),
            )
            .unwrap();
    }
    let exact = guidance(&library, "Open file", None, "zh-CN").rules;
    assert_eq!(exact.len(), 1);
    assert_eq!(exact[0].source, "Open file");
    let separate = guidance(&library, "Open file then Open folder", None, "zh-CN").rules;
    assert_eq!(separate.len(), 2);
}

#[test]
fn indexed_guidance_matches_full_scan_in_library_order() {
    let envelope = r#"["menu",["Toolbar action"]]"#;
    let plural = r#"["menu",[],"file","files",1,"nplurals=2; plural=n!=1;"]"#;
    let malformed = r#"["menu",[5]]"#;
    let mut library = TermLibrary::new();
    for (source, scope, language) in [
        ("Open", None, "zh-CN"),
        ("打开菜单", Some("menu"), "zh-CN"),
        ("Open", Some(envelope), "zh-CN"),
        ("file", None, "zh-CN"),
        ("Open", Some("menu"), "zh-CN"),
        ("Open file", None, "zh-CN"),
        ("打开", Some(envelope), "zh-CN"),
        ("打开", None, "zh-CN"),
        ("open", None, "zh-CN"),
        ("Open", Some(plural), "zh-CN"),
        ("Open", Some(malformed), "zh-CN"),
        ("Open", Some(""), "zh-CN"),
        ("C++", None, "zh-CN"),
        ("Open", Some("other"), "zh-CN"),
        ("Open", Some("menu"), "ja"),
        ("Open", None, "ja"),
    ] {
        library
            .add_term(
                source.into(),
                format!("rule {}", library.terms.len()),
                String::new(),
                scope.map(str::to_owned),
                language.into(),
            )
            .unwrap();
    }
    for style_scope in [
        None,
        Some("menu"),
        Some(envelope),
        Some(malformed),
        Some(""),
    ] {
        library
            .update_style_summary(
                "Style".into(),
                "zh_CN".into(),
                style_scope.map(str::to_owned),
            )
            .unwrap();
        for language in ["zh_Hans", "ja", "zh-TW"] {
            let index = TermIndex::new(library.clone(), language);
            for context in [
                None,
                Some(""),
                Some("menu"),
                Some("other"),
                Some(envelope),
                Some(plural),
                Some(malformed),
                Some(r#"["menu",[],"extra"]"#),
                Some("[null,[]]"),
                Some(r#"[ "", [] ]"#),
                Some(r#"[ "menu", [], null, {}, false, 2 ]"#),
                Some(r#"["menu",[]] trailing"#),
            ] {
                for source in [
                    "",
                    "Open",
                    "Open file",
                    "Open file then Open folder and file",
                    "_Open Open42 7Open OpenGL",
                    "éOpen界 open C++X myC++",
                    "打开菜单",
                    "打开菜单后打开 Open",
                ] {
                    let guidance = index.guidance(source, context);
                    let indexed: Vec<_> = guidance
                        .rules
                        .iter()
                        .map(|rule| (rule.source.as_str(), rule.translation.as_str()))
                        .collect();
                    let full_scan: Vec<_> = library
                        .full_scan_terms(source, context, language)
                        .into_iter()
                        .map(|term| (term.source.as_str(), term.user_translation.as_str()))
                        .collect();
                    assert_eq!(indexed, full_scan, "{source:?} / {context:?} / {language}");
                    assert_eq!(
                        guidance.style.as_deref(),
                        library
                            .full_scan_style(language, context)
                            .map(|style| style.prompt.as_str()),
                        "{style_scope:?} / {context:?} / {language}"
                    );
                }
            }
        }
    }
}

#[test]
fn library_schema_requires_target_language_and_revision() {
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("terms.json");
    let mut library = TermLibrary::new();
    library
        .add_term("a".into(), "b".into(), "c".into(), None, "en".into())
        .unwrap();
    let mut value = serde_json::to_value(library).unwrap();
    value["terms"][0]
        .as_object_mut()
        .unwrap()
        .remove("language");
    std::fs::write(&path, serde_json::to_vec(&value).unwrap()).unwrap();
    assert!(TermLibrary::load_from_file(path).is_err());
}

#[cfg(windows)]
#[test]
fn windows_failed_atomic_replace_keeps_previous_revision_and_json() {
    use std::os::windows::fs::OpenOptionsExt;
    let temp = tempfile::tempdir().unwrap();
    let path = temp.path().join("memory.json");
    TranslationMemory::confirm(&path, vec![pair("a", "before", None, "en")]).unwrap();
    let before = std::fs::read(&path).unwrap();
    let reader = std::fs::OpenOptions::new()
        .read(true)
        .share_mode(1)
        .open(&path)
        .unwrap();
    assert!(TranslationMemory::confirm(&path, vec![pair("a", "after", None, "en")]).is_err());
    drop(reader);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    let loaded = TranslationMemory::new_from_file(&path).unwrap();
    assert_eq!(loaded.revision, 1);
    assert_eq!(loaded.memory[&memory_key("a", None, "en")], "before");
}
