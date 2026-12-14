use super::memory_key;
use crate::services::structural_validator::alternate_plural_source;
use indexmap::IndexMap;
use serde_json::Value;
use std::collections::HashMap;

/// One index for the translator's immutable memory snapshot and target language.
/// A bucket with different historical translations is never resolved by insertion order.
#[derive(Debug, Clone, Default)]
pub(crate) struct UeLocationIndex {
    buckets: HashMap<String, Option<usize>>,
}

impl UeLocationIndex {
    pub(super) fn lookup<'a>(
        index: &mut Option<Self>,
        memory: &'a IndexMap<String, String>,
        source: &str,
        context: Option<&str>,
        target: &str,
    ) -> Option<&'a str> {
        let normalized = normalize_context(source, context?)?;
        let index = index.get_or_insert_with(|| Self::build(memory, target));
        let candidate = (*index
            .buckets
            .get(&memory_key(source, Some(&normalized), target))?)?;
        memory.get_index(candidate).map(|(_, value)| value.as_str())
    }

    fn build(memory: &IndexMap<String, String>, target: &str) -> Self {
        let mut buckets = HashMap::<_, Option<usize>>::new();
        for (index, (key, translation)) in memory.iter().enumerate() {
            let Ok((source, Some(context), language)) =
                serde_json::from_str::<(String, Option<String>, String)>(key)
            else {
                continue;
            };
            if language != target {
                continue;
            }
            let Some(normalized) = normalize_context(&source, &context) else {
                continue;
            };
            buckets
                .entry(memory_key(&source, Some(&normalized), target))
                .and_modify(|candidate| {
                    if candidate.is_some_and(|previous| {
                        memory
                            .get_index(previous)
                            .is_none_or(|(_, value)| value != translation)
                    }) {
                        *candidate = None;
                    }
                })
                .or_insert(Some(index));
        }
        Self { buckets }
    }
}

struct Location<'a> {
    comment_index: usize,
    path: &'a str,
    prefix: &'a str,
    line: u32,
}

fn source_location(comment_index: usize, comment: &str) -> Option<Location<'_>> {
    let location = comment.strip_prefix("SourceLocation:")?;
    let value = location.trim_start_matches([' ', '\t']);
    if value.len() == location.len() {
        return None;
    }
    let (path, digits) = value.strip_suffix(')')?.rsplit_once('(')?;
    let (stem, extension) = path.rsplit(['/', '\\']).next()?.rsplit_once('.')?;
    if stem.trim().is_empty()
        || extension.is_empty()
        || !extension.bytes().all(|ch| ch.is_ascii_alphanumeric())
        || path.chars().any(char::is_control)
        || digits.starts_with('0')
        || !digits.bytes().all(|ch| ch.is_ascii_digit())
    {
        return None;
    }
    Some(Location {
        comment_index,
        path,
        prefix: &comment[..comment.len() - digits.len() - 2],
        line: digits.parse().ok()?,
    })
}

fn normalize_context(source: &str, context: &str) -> Option<String> {
    if !context.starts_with('[')
        || !context.contains("SourceLocation:")
        || !context.contains("Key:")
    {
        return None;
    }
    let mut envelope: Vec<Value> = serde_json::from_str(context).ok()?;
    match envelope.as_slice() {
        [Value::String(_), Value::Array(_)] => {}
        [Value::String(_), Value::Array(_), ..]
            if alternate_plural_source(source, context).is_some() => {}
        _ => return None,
    }
    // Only the digit spans may change, not the JSON representation or other fields.
    if serde_json::to_string(&envelope).ok()?.as_str() != context {
        return None;
    }
    let comments = envelope.get_mut(1)?.as_array_mut()?;
    let mut locations = Vec::new();
    let mut has_key = false;
    for (index, value) in comments.iter().enumerate() {
        let comment = value.as_str()?;
        if let Some(key) = comment.strip_prefix("Key:") {
            let value = key.trim_start_matches([' ', '\t']);
            if value.len() == key.len() || value.trim().is_empty() {
                return None;
            }
            has_key = true;
        }
        if comment.starts_with("SourceLocation:") {
            locations.push(source_location(index, comment)?);
        }
    }
    if !has_key || locations.is_empty() {
        return None;
    }
    // Preserve comment positions as well as relative ordering of repeated paths.
    // For a repeated path, (2),(8) can become (12),(18), but not (18),(12).
    locations.sort_unstable_by(|a, b| (a.path, a.line).cmp(&(b.path, b.line)));
    let mut previous: Option<(&str, u32, usize)> = None;
    let mut updates = Vec::with_capacity(locations.len());
    for entry in locations {
        let rank = previous
            .filter(|(path, _, _)| *path == entry.path)
            .map_or(1, |(_, line, rank)| rank + usize::from(line != entry.line));
        updates.push((entry.comment_index, format!("{}({rank})", entry.prefix)));
        previous = Some((entry.path, entry.line, rank));
    }
    for (index, value) in updates {
        comments[index] = Value::String(value);
    }
    serde_json::to_string(&envelope).ok()
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::normalize_context;
    use crate::formats::po::PoFormat;
    use crate::services::AITranslator;
    use crate::services::batch_progress_channel::{TranslationInput, TranslationSource};
    use crate::services::response_validator::validate_phrase_rules;
    use crate::services::term_library::{PhraseRule, TermGuidance};
    use crate::services::translation_memory::TranslationMemory;

    fn envelope(context: &str, key: &str, note: &str, refs: &[(&str, u32)]) -> String {
        let mut comments = vec![format!("Key:\t{key}"), note.to_owned()];
        comments.extend(
            refs.iter()
                .map(|(path, line)| format!("SourceLocation:\t{path}({line})")),
        );
        serde_json::json!([context, comments]).to_string()
    }

    fn input(text: &str, context: &str) -> TranslationInput {
        TranslationInput {
            text: text.into(),
            context: Some(context.into()),
        }
    }

    #[tokio::test]
    async fn moved_ue_entry_reuses_reviewable_memory_without_request_or_auto_learning() {
        let fixture = include_str!("../../../../examples/Game.po");
        let previous = PoFormat::parse_document(fixture).unwrap();
        let current =
            PoFormat::parse_document(&fixture.replace("Source/UI.cpp(1)", "Source/UI.cpp(20)"))
                .unwrap();
        let previous = &previous.entries[0];
        let current = &current.entries[0];
        assert_eq!(current.msgctxt, "HUD,Inventory");
        let old_context = serde_json::json!([previous.msgctxt, previous.comments]).to_string();
        let new_context = serde_json::json!([current.msgctxt, current.comments]).to_string();
        assert_ne!(old_context, new_context);
        let mut memory = TranslationMemory::new();
        memory.clear();
        memory.add_translation(
            previous.msgid.clone(),
            "打开背包".into(),
            Some(&old_context),
            "zh-CN",
        );
        let mut translator =
            AITranslator::for_test("http://127.0.0.1:0".into(), Some("zh-Hans"), Some(memory));
        let input = input(&current.msgid, &new_context);
        let result = translator
            .translate_inputs(&[input.clone(), input])
            .await
            .unwrap();
        assert!(
            result
                .iter()
                .all(|item| item.source == TranslationSource::Tm && item.translation == "打开背包")
        );
        assert_eq!(result.len(), 2);
        assert_eq!(translator.batch_stats.tm_hits, 2);
        assert_eq!(translator.batch_stats.ai_translated, 0);
        assert_eq!(translator.get_token_stats().total_tokens, 0);
        assert_eq!(translator.get_translation_memory().unwrap().get_size(), 1);
    }

    #[test]
    fn source_key_locale_paths_and_comment_boundaries_do_not_relax() {
        let path = "Source/Ui Files/Menu (Windows).cpp";
        let other = "Source/UI.h";
        let make =
            |refs: &[(&str, u32)]| envelope("Menu,Open", "Open", "Verb, not adjective", refs);
        let old = make(&[(path, 2), (other, 3), (path, 8)]);
        let new_locations = [(path, 11), (other, 50), (path, 82)];
        let current = make(&new_locations);
        let mut tm = TranslationMemory::new();
        tm.clear();
        tm.add_translation("Open".into(), "打开".into(), Some(&old), "zh-CN");
        let mut index = None;
        assert_eq!(
            tm.lookup_for_translation(&input("Open", &old), "zh-Hans", &mut index, true, |_| false)
                .as_deref(),
            Some("打开")
        );
        assert!(index.is_none());
        assert_eq!(
            tm.lookup_for_translation(
                &input("Open", &current),
                "zh-Hans",
                &mut index,
                true,
                |_| true
            )
            .as_deref(),
            Some("打开")
        );
        for (source, changed) in [
            ("Close", current.clone()),
            (
                "Open",
                envelope("Menu,Close", "Open", "Verb, not adjective", &new_locations),
            ),
            (
                "Open",
                envelope("Menu,Open", "Close", "Verb, not adjective", &new_locations),
            ),
            (
                "Open",
                envelope("Menu,Open", "Open", "Adjective", &new_locations),
            ),
            (
                "Open",
                make(&[
                    ("Elsewhere/Ui Files/Menu (Windows).cpp", 11),
                    (other, 50),
                    (path, 82),
                ]),
            ),
            ("Open", make(&[(other, 50), (path, 11), (path, 82)])),
            ("Open", make(&[(path, 82), (other, 50), (path, 11)])),
            ("Open", make(&[(path, 11), (other, 50)])),
            ("Open", current.replace("(82)", "(unknown)")),
            ("Open", current.replace("Key:", "Note:")),
        ] {
            assert!(
                tm.lookup_for_translation(
                    &input(source, &changed),
                    "zh-Hans",
                    &mut index,
                    true,
                    |_| true
                )
                .is_none(),
                "{source} / {changed}"
            );
        }
        let mut other_language_index = None;
        assert!(
            tm.lookup_for_translation(
                &input("Open", &current),
                "zh-Hant",
                &mut other_language_index,
                true,
                |_| true
            )
            .is_none()
        );
    }

    #[test]
    fn only_one_translation_that_preserves_structure_and_current_terms_is_reused() {
        let make = |line| {
            envelope(
                "Menu,Open",
                "Open",
                "Preserve placeholder",
                &[("Source/UI.cpp", line)],
            )
        };
        let contexts = [make(10), make(20), make(30)];
        let prompt = input("Open {Item}", &contexts[2]);
        let guidance = TermGuidance {
            rules: vec![PhraseRule {
                source: "Open".into(),
                translation: "打开".into(),
            }],
            style: None,
        };
        let obeys_term = |value: &str| validate_phrase_rules(&prompt, value, &guidance).is_ok();
        for (first, second, expected) in [
            ("打开 {Item}", "打开 {Item}", Some("打开 {Item}")),
            ("打开 {Item}", "开启 {Item}", None),
            ("打开", "打开", None),
            ("开启 {Item}", "开启 {Item}", None),
        ] {
            let mut tm = TranslationMemory::new();
            tm.clear();
            tm.add_translation(
                prompt.text.clone(),
                first.into(),
                Some(&contexts[0]),
                "zh-Hans",
            );
            tm.add_translation(
                prompt.text.clone(),
                second.into(),
                Some(&contexts[1]),
                "zh-Hans",
            );
            let mut index = None;
            assert_eq!(
                tm.lookup_for_translation(&prompt, "zh-CN", &mut index, false, obeys_term)
                    .as_deref(),
                expected
            );
        }
        let mut tm = TranslationMemory::new();
        tm.clear();
        tm.add_translation(
            prompt.text.clone(),
            "打开 {Item}".into(),
            Some(&contexts[0]),
            "zh-Hans",
        );
        tm.add_translation(
            prompt.text.clone(),
            "当前 {Item}".into(),
            Some(&contexts[2]),
            "zh-Hans",
        );
        let mut index = None;
        assert_eq!(
            tm.lookup_for_translation(&prompt, "zh-Hans", &mut index, true, |_| true)
                .as_deref(),
            Some("当前 {Item}")
        );
        assert!(
            tm.lookup_for_translation(&prompt, "zh-Hans", &mut index, false, obeys_term)
                .is_none()
        );
        assert!(index.is_none());
        tm.add_translation(
            prompt.text.clone(),
            "当前".into(),
            Some(&contexts[2]),
            "zh-Hans",
        );
        assert!(
            tm.lookup_for_translation(&prompt, "zh-Hans", &mut index, true, |_| true)
                .is_none()
        );
        assert!(index.is_none());
    }

    #[test]
    fn valid_plural_envelopes_preserve_the_rule_and_slot() {
        let make = |line, slot, rule| {
            serde_json::json!([
                "Inventory",
                [
                    "Key:\tCount".to_string(),
                    format!("SourceLocation:\tSource/HUD.cpp({line})")
                ],
                "One item",
                "{Count} items",
                slot,
                rule,
            ])
            .to_string()
        };
        let rule = "nplurals=2; plural=n!=1;";
        let previous = normalize_context("{Count} items", &make(1, 1, rule)).unwrap();
        assert_eq!(
            normalize_context("{Count} items", &make(40, 1, rule)),
            Some(previous.clone())
        );
        assert_ne!(
            normalize_context("{Count} items", &make(40, 0, rule)),
            Some(previous)
        );
        assert!(normalize_context("{Count} items", &make(40, 2, rule)).is_none());
        assert!(normalize_context("Other", &make(40, 1, rule)).is_none());
    }
}
