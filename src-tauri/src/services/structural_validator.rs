//! Structural checks shared by generated translations and translation memory.
use super::placeholder_validator::{placeholder_ranges, validate_placeholders};
use crate::error::AppError;
use regex::Regex;
use std::{ops::Range, sync::LazyLock};

static MARKUP: LazyLock<Result<Regex, regex::Error>> = LazyLock::new(|| {
    Regex::new(concat!(
        r#"(?s)<!--.*?-->|<!\[CDATA\[.*?\]\]>|</>|</?([\p{L}_:][\p{L}\p{N}\p{M}_.:-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?/?>"#,
        r#"|(?P<unfinished></[\p{L}_:]|<!--|<!\[CDATA\[|<[\p{L}_:][\w.:-]*(?:\s+[\p{L}_:][\w.:-]*\s*=|(?:\s+[\w.:-]+)*\s*/?\z))"#,
    ))
});

pub(super) fn protected_text_ranges(text: &str) -> Vec<Range<usize>> {
    let mut ranges = Vec::new();
    if text.contains(['%', '{']) {
        ranges.extend(placeholder_ranges(text));
    }
    if text.contains('<')
        && let Ok(pattern) = MARKUP.as_ref()
    {
        ranges.extend(pattern.find_iter(text).map(|matched| matched.range()));
    }
    ranges
}

pub(super) fn validate_structure(source: &str, translation: &str) -> Result<(), AppError> {
    validate_placeholders(source, translation)?;
    if source.matches("%%").count() != translation.matches("%%").count() {
        return Err(AppError::translation(
            "译文改变了转义百分号 %% 的数量",
            false,
        ));
    }
    if !source.contains('<') && !translation.contains('<') {
        return Ok(());
    }
    let markup = MARKUP
        .as_ref()
        .map_err(|err| AppError::config(format!("无法初始化标签校验规则: {err}")))?;
    let mut target = markup.captures_iter(translation);
    let mut open = Vec::new();
    for expected in markup.captures_iter(source) {
        let name = expected
            .get(1)
            .map(|m| m.as_str())
            .unwrap_or("注释或 CDATA");
        let Some(tag) = target.next() else {
            return Err(AppError::translation(
                format!("译文缺少原文标签 <{name}>"),
                false,
            ));
        };
        if tag.name("unfinished").is_some() {
            return Err(AppError::translation("译文含未闭合的标签或标记", false));
        }
        if tag[0] != expected[0] {
            return Err(AppError::translation(
                format!("译文改变了原文标签 <{name}> 的名称、顺序或属性"),
                false,
            ));
        }
        // Unreal UMG rich text uses a nameless closing tag.
        if &tag[0] == "</>" {
            if open.pop().is_none() {
                return Err(AppError::translation("译文闭合标签 </> 不匹配", false));
            }
            continue;
        }
        let Some(name) = tag.get(1).map(|m| m.as_str()) else {
            continue;
        };
        if tag[0].starts_with("</") {
            // A void HTML name can still be a paired XML element, e.g. <source>.
            // An explicitly closed ancestor may follow omitted HTML end tags.
            while open
                .last()
                .is_some_and(|&last| last != name && html_end_may_be_omitted(last))
            {
                open.pop();
            }
            if open.pop() != Some(name) {
                return Err(AppError::translation(
                    format!("译文闭合标签 </{name}> 不匹配"),
                    false,
                ));
            }
        } else if !tag[0].ends_with("/>") && !is_key_label(&tag[0], source) {
            open.push(name);
        }
    }
    if let Some(tag) = target.next() {
        if tag.name("unfinished").is_some() {
            return Err(AppError::translation("译文含未闭合的标签或标记", false));
        }
        let name = tag.get(1).map(|m| m.as_str()).unwrap_or("注释或 CDATA");
        return Err(AppError::translation(
            format!("译文多出标签 <{name}>"),
            false,
        ));
    }
    if let Some(name) = open
        .into_iter()
        .rev()
        .find(|name| !html_end_may_be_omitted(name))
    {
        return Err(AppError::translation(
            format!("译文标签 <{name}> 未闭合"),
            false,
        ));
    }
    Ok(())
}

fn is_key_label(tag: &str, source: &str) -> bool {
    matches!(
        tag,
        "<Enter>"
            | "<Esc>"
            | "<Escape>"
            | "<Space>"
            | "<Tab>"
            | "<Backspace>"
            | "<Shift>"
            | "<Ctrl>"
            | "<Alt>"
            | "<Delete>"
            | "<Return>"
    ) && !source.contains(&format!("</{}", &tag[1..]))
}

fn html_end_may_be_omitted(name: &str) -> bool {
    const NAMES: &[&str] = &[
        "area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "param",
        "source", "track", "wbr", "html", "head", "body", "li", "dt", "dd", "p", "rt", "rp",
        "option", "optgroup", "colgroup", "thead", "tbody", "tfoot", "tr", "td", "th",
    ];
    NAMES.iter().any(|t| name.eq_ignore_ascii_case(t))
}

/// PO plural slots carry both source forms. One whole form must match, including
/// its tags and its placeholders; features from two forms cannot be combined.
pub(crate) fn validate_input_structure(
    source: &str,
    context: Option<&str>,
    translation: &str,
) -> Result<(), AppError> {
    let Err(error) = validate_structure(source, translation) else {
        return Ok(());
    };
    if let Some(singular) = context.and_then(|text| alternate_plural_source(source, text))
        && validate_structure(&singular, translation).is_ok()
    {
        return Ok(());
    }
    Err(error)
}

pub(super) fn alternate_plural_source(source: &str, context: &str) -> Option<String> {
    // translationSlots encodes [msgctxt, comments, singular, plural, index, Plural-Forms].
    let (_, _, singular, plural, index, rule): (
        String,
        Vec<String>,
        String,
        String,
        usize,
        String,
    ) = serde_json::from_str(context).ok()?;
    let mut fields = rule.split(';').filter_map(|part| part.split_once('='));
    let count: usize = fields
        .clone()
        .find(|(key, _)| key.trim() == "nplurals")?
        .1
        .trim()
        .parse()
        .ok()?;
    (source == plural
        && !singular.trim().is_empty()
        && (1..=20).contains(&count)
        && index < count
        && fields.any(|(key, value)| key.trim() == "plural" && !value.trim().is_empty()))
    .then_some(singular)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn agrees_with_editor_qa_on_shared_examples() -> Result<(), serde_json::Error> {
        let cases: Vec<(String, String, String)> = serde_json::from_str(include_str!(
            "../../../src/__tests__/fixtures/translationStructure.json"
        ))?;
        for (source, target, expected) in cases {
            assert_eq!(
                validate_structure(&source, &target).is_ok(),
                expected == "ok",
                "{source} -> {target}"
            );
        }
        Ok(())
    }

    #[test]
    fn preserves_printf_argument_identity_including_width_and_precision() {
        for (source, target) in [
            ("%s %ld", "%2$ld %1$s"),
            ("%*.*f %s", "%4$s %3$*1$.*2$f"),
            ("%(name)s {0} %lld {label}", "{label} %lld %(name)s {0}"),
        ] {
            assert!(
                validate_structure(source, target).is_ok(),
                "{source} -> {target}"
            );
        }
        for target in ["%1$d %2$s", "%d %s", "%2$d %s", "%0$s %2$d"] {
            assert!(validate_structure("%s %d", target).is_err(), "{target}");
        }
        assert!(validate_structure("%*.*f", "%3$*2$.*1$f").is_err());
        for spec in ["Temperature: % 8.2f", "%.f"] {
            assert!(validate_structure(spec, "温度").is_err());
        }
        assert!(validate_structure("50% discount", "打五折").is_ok());
    }

    #[test]
    fn checks_xml_pairs_attributes_and_html_void_tags() {
        let source = r#"<ui:p title="a>b"><b>Hello</b><BR><icon/></ui:p>"#;
        assert!(validate_structure(source, &source.replace("Hello", "你好")).is_ok());
        for target in ["Hello", "<b>Hello", "<b>Hello</i>", "<b>Hello</b><img>"] {
            assert!(validate_structure("<b>Hello</b>", target).is_err());
        }
        assert!(validate_structure("<b><i>x</b></i>", "<b><i>y</b></i>").is_err());
        assert!(validate_structure("<source>Hello</source>", "<source>你好</source>").is_ok());
        assert!(validate_structure("<ul><li>One<li>Two</ul>", "<ul><li>一<li>二</ul>").is_ok());
        assert!(validate_structure("Press <Enter>", "按下 <Enter>").is_ok());
        assert!(validate_structure("Press <Enter>", "按下").is_err());
        assert!(validate_structure("Hello", "你好<input disabled").is_err());
        assert!(validate_structure("a < b", "甲 < 乙").is_ok());
        for damaged in ["你好<b", "你好</b", "你好<!--", r#"你好<a href="未闭合"#] {
            assert!(validate_structure("Hello", damaged).is_err());
        }
    }

    #[test]
    fn alternate_requires_a_matching_plural_envelope_and_a_complete_source_form() {
        let context = r#"["",[],"<b>One</b>","<i>%d files</i>",0,"nplurals=2; plural=n!=1;"]"#;
        let plural = "<i>%d files</i>";
        assert!(validate_input_structure(plural, Some(context), "<b>一个</b>").is_ok());
        assert!(validate_input_structure(plural, Some(context), "<b>%d 个</b>").is_err());
        assert!(validate_input_structure("other %d", Some(context), "<b>一个</b>").is_err());
    }
}
