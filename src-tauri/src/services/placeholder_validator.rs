use crate::error::AppError;
use regex::{Match, Regex};
use std::{collections::BTreeMap, ops::Range, sync::LazyLock};

static PLACEHOLDER_PATTERN: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(concat!(
        r"%%|%(?:[0-9]+\$|\([A-Za-z0-9_]+\))?[-+ #0']*(?:[0-9]+|\*(?:[0-9]+\$)?)?",
        r"(?:\.(?:[0-9]*|\*(?:[0-9]+\$)?))?(?:hh|ll|[hljztL])?[diuoxXfFeEgGaAcspn]",
        r"|\{\{[A-Za-z0-9_]+\}\}|\{[A-Za-z0-9_]+\}",
    ))
});

pub(crate) fn validate_placeholders(source: &str, translation: &str) -> Result<(), AppError> {
    if !source.contains(['%', '{']) && !translation.contains(['%', '{']) {
        return Ok(());
    }
    let pattern = PLACEHOLDER_PATTERN
        .as_ref()
        .map_err(|error| AppError::config(format!("无法初始化占位符校验规则: {error}")))?;
    let tokens = |text| {
        placeholder_matches(text, pattern)
            .map(|matched| matched.as_str())
            .filter(|token| *token != "%%")
            .collect::<Vec<_>>()
    };
    let source = tokens(source);
    let translation = tokens(translation);
    if let Err(error) = compare_counts(source.iter().copied(), translation.iter().copied()) {
        if source
            .iter()
            .chain(&translation)
            .any(|token| token.contains('$'))
            && let Some(expected) = positional_signature(&source)
            && positional_signature(&translation).as_ref() == Some(&expected)
        {
            return Ok(());
        }
        return Err(error);
    }
    let sequential = |token: &&str| {
        token.starts_with('%')
            && !token.starts_with("%(")
            && split_position(&token[1..]).0.is_none()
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

/// Include the argument consumed by each conversion, width and precision.
/// A translation may switch to fully numbered directives and move them together.
fn positional_signature(tokens: &[&str]) -> Option<Vec<String>> {
    let mut next = 0;
    let mut numbered = None;
    let mut argument = |position: Option<&str>| -> Option<usize> {
        let explicit = position.is_some();
        if *numbered.get_or_insert(explicit) != explicit {
            return None;
        }
        if let Some(position) = position {
            position.parse().ok().filter(|index| *index > 0)
        } else {
            next += 1;
            Some(next)
        }
    };
    let mut signature = Vec::with_capacity(tokens.len());
    for &token in tokens {
        if !token.starts_with('%') || token.starts_with("%(") {
            signature.push(token.to_string());
            continue;
        }
        let (value, spec) = split_position(&token[1..]);
        let mut parts = spec.split('*');
        let mut format = parts.next()?.to_string();
        for part in parts {
            let (position, suffix) = split_position(part);
            format.push_str(&format!("*{}${}", argument(position)?, suffix));
        }
        signature.push(format!("%{}${format}", argument(value)?));
    }
    signature.sort_unstable();
    Some(signature)
}

fn split_position(spec: &str) -> (Option<&str>, &str) {
    match spec.split_once('$') {
        Some((index, rest)) if !index.is_empty() && index.bytes().all(|b| b.is_ascii_digit()) => {
            (Some(index), rest)
        }
        _ => (None, spec),
    }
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

pub(super) fn placeholder_ranges(text: &str) -> impl Iterator<Item = Range<usize>> {
    PLACEHOLDER_PATTERN
        .as_ref()
        .ok()
        .into_iter()
        .flat_map(move |pattern| placeholder_matches(text, pattern))
        .map(|matched| matched.range())
}

fn placeholder_matches<'a>(text: &'a str, pattern: &'a Regex) -> impl Iterator<Item = Match<'a>> {
    pattern.find_iter(text).filter_map(move |matched| {
        let token = matched.as_str();
        if let Some(body) = token.strip_prefix('%') {
            let conversion = body.trim_start_matches(' ');
            if conversion.len() == 1
                && conversion.as_bytes()[0].is_ascii_alphabetic()
                && (body != conversion
                    || text[..matched.start()].ends_with(|c: char| c.is_ascii_digit()))
                && text[matched.end()..].starts_with(|c: char| c.is_ascii_alphabetic())
            {
                return None;
            }
        }
        // Ignore partial matches inside a malformed run of braces.
        if token.starts_with('{')
            && (text[..matched.start()].ends_with('{') || text[matched.end()..].starts_with('}'))
        {
            return None;
        }
        Some(matched)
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
