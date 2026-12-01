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
    let (merged, ()) = TranslationMemory::transaction(&path, None, |memory| {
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
                Some(r#"[null,[]]"#),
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
