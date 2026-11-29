use crate::error::AppError;
use regex::Regex;
use std::{collections::BTreeMap, sync::LazyLock};

static PLACEHOLDER_PATTERN: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(concat!(
        r"%%|%(?:[0-9]+\$|\([A-Za-z0-9_]+\))?[-+#0']*[0-9]*(?:\.[0-9]+)?[sdfuixX]",
        r"|\{\{[A-Za-z0-9_]+\}\}|\{[A-Za-z0-9_]+\}",
    ))
});

pub(crate) fn validate_placeholders(source: &str, translation: &str) -> Result<(), AppError> {
    let pattern = PLACEHOLDER_PATTERN
        .as_ref()
        .map_err(|error| AppError::config(format!("无法初始化占位符校验规则: {error}")))?;
    let source = count_placeholders(source, pattern);
    let translation = count_placeholders(translation, pattern);
    if source == translation {
        return Ok(());
    }

    let mut differences = Vec::new();
    if let Some(missing) = format_difference(&source, &translation) {
        differences.push(format!("缺少 {missing}"));
    }
    if let Some(extra) = format_difference(&translation, &source) {
        differences.push(format!("多出 {extra}"));
    }
    Err(AppError::translation(
        format!("译文占位符不一致（{}）", differences.join("；")),
        false,
    ))
}

fn count_placeholders<'a>(text: &'a str, pattern: &Regex) -> BTreeMap<&'a str, usize> {
    let mut counts = BTreeMap::new();
    for matched in pattern.find_iter(text) {
        let token = matched.as_str();
        if token == "%%" {
            continue;
        }
        // Ignore partial matches inside a malformed run of braces.
        if token.starts_with('{')
            && (text[..matched.start()].ends_with('{') || text[matched.end()..].starts_with('}'))
        {
            continue;
        }
        *counts.entry(token).or_default() += 1;
    }
    counts
}

fn format_difference(
    expected: &BTreeMap<&str, usize>,
    actual: &BTreeMap<&str, usize>,
) -> Option<String> {
    let differences: Vec<_> = expected
        .iter()
        .filter_map(|(&token, &count)| {
            let difference = count.saturating_sub(actual.get(token).copied().unwrap_or_default());
            (difference > 0).then(|| format!("{token} ×{difference}"))
        })
        .collect();
    (!differences.is_empty()).then(|| differences.join("、"))
}
