use crate::error::AppError;
use regex::Regex;
use std::{collections::BTreeMap, sync::LazyLock};

static PLACEHOLDER_PATTERN: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(concat!(
        r"%%|%(?:[0-9]+\$|\([A-Za-z0-9_]+\))?[-+#0']*[0-9]*(?:\.[0-9]+)?[sdfuixX]",
        r"|\{\{[A-Za-z0-9_]+\}\}|\{[A-Za-z0-9_]+\}",
    ))
});

static ASSIST_PLACEHOLDER_PATTERN: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(concat!(
        r"%%|%(?:[0-9]+\$|\([A-Za-z0-9_]+\))?[-+#0']*(?:[0-9]+|\*(?:[0-9]+\$)?)?",
        r"(?:\.(?:[0-9]+|\*(?:[0-9]+\$)?))?(?:hh|ll|[hljztL])?[diuoxXfFeEgGaAcspn]",
        r"|\{\{[A-Za-z0-9_]+\}\}|\{[A-Za-z0-9_]+\}",
    ))
});

pub(crate) fn validate_placeholders(source: &str, translation: &str) -> Result<(), AppError> {
    let pattern = PLACEHOLDER_PATTERN
        .as_ref()
        .map_err(|error| AppError::config(format!("无法初始化占位符校验规则: {error}")))?;
    compare_counts(
        placeholder_tokens(source, pattern, false),
        placeholder_tokens(translation, pattern, false),
    )
}

pub(super) fn validate_assist_placeholders(
    source: &str,
    translation: &str,
) -> Result<(), AppError> {
    let pattern = ASSIST_PLACEHOLDER_PATTERN
        .as_ref()
        .map_err(|error| AppError::config(format!("无法初始化占位符校验规则: {error}")))?;
    let source: Vec<_> = placeholder_tokens(source, pattern, true).collect();
    let translation: Vec<_> = placeholder_tokens(translation, pattern, true).collect();
    compare_counts(source.iter().copied(), translation.iter().copied())?;
    let sequential = |token: &&str| {
        token.starts_with('%')
            && *token != "%%"
            && !token.starts_with("%(")
            && !token[1..].split_once('$').is_some_and(|(index, _)| {
                !index.is_empty() && index.bytes().all(|byte| byte.is_ascii_digit())
            })
    };
    if !source
        .into_iter()
        .filter(sequential)
        .eq(translation.into_iter().filter(sequential))
    {
        return Err(AppError::translation(
            "译文改变了 printf 占位符的顺序",
            false,
        ));
    }
    Ok(())
}

fn compare_counts<'a>(
    source: impl Iterator<Item = &'a str>,
    translation: impl Iterator<Item = &'a str>,
) -> Result<(), AppError> {
    fn counts<'a>(tokens: impl Iterator<Item = &'a str>) -> BTreeMap<&'a str, usize> {
        let mut counts = BTreeMap::new();
        for token in tokens {
            *counts.entry(token).or_default() += 1;
        }
        counts
    }
    let source = counts(source);
    let translation = counts(translation);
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

fn placeholder_tokens<'a>(
    text: &'a str,
    pattern: &'a Regex,
    assist: bool,
) -> impl Iterator<Item = &'a str> {
    pattern.find_iter(text).filter_map(move |matched| {
        let token = matched.as_str();
        if !assist && token == "%%" {
            return None;
        }
        if assist
            && token.len() == 2
            && token.starts_with('%')
            && token.as_bytes()[1].is_ascii_alphabetic()
            && text[..matched.start()].ends_with(|c: char| c.is_ascii_digit())
            && text[matched.end()..].starts_with(|c: char| c.is_ascii_alphabetic())
        {
            return None;
        }
        // Ignore partial matches inside a malformed run of braces.
        if token.starts_with('{')
            && (text[..matched.start()].ends_with('{') || text[matched.end()..].starts_with('}'))
        {
            return None;
        }
        Some(token)
    })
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
