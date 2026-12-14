//! Gettext PO parsing and serialization, including preserved entry metadata.

use std::{
    borrow::Cow,
    collections::{BTreeMap, btree_map::Entry},
};

use rspolib::{POEntry as RspolibEntry, POFile, escaping::unescape, pofile};

use super::{LocalizationFormat, LocalizationFormatId, UnifiedDocument};
use crate::error::AppError;
use crate::services::po_parser::{PODocument, POEntry, POLayout};

pub(crate) struct PoFormat;

impl PoFormat {
    pub(crate) fn parse_document(content: &str) -> Result<PODocument, AppError> {
        let text = content.strip_prefix('\u{feff}').unwrap_or(content);
        let (file, mut histories) = parse_entries(text)?;
        let mut layout = POLayout {
            bom: text.len() != content.len(),
            crlf: text
                .split_once('\n')
                .is_some_and(|(first, _)| first.ends_with('\r')),
            ..Default::default()
        };
        let mut document = PODocument {
            header: file.header,
            entries: Vec::with_capacity(file.entries.len()),
            ..Default::default()
        };
        for (index, entry) in file.entries.into_iter().enumerate() {
            if entry.msgid.is_empty() && entry.msgctxt.is_none() && !entry.obsolete {
                if layout.header_text.is_some() {
                    return Err(AppError::parse("PO 文件包含多个元信息头"));
                }
                let header = entry.msgstr.unwrap_or_default();
                validate_encoding(&header)?;
                let mut has_repeated_fields = false;
                for (key, value) in header.lines().filter_map(header_field) {
                    match document.metadata.entry(key.into()) {
                        Entry::Vacant(slot) => {
                            slot.insert(value.into());
                        }
                        Entry::Occupied(_) => has_repeated_fields = true,
                    }
                }
                if has_repeated_fields {
                    layout.header_lines = multiline_header_source(text, entry.linenum);
                }
                document.metadata_is_fuzzy = entry.flags.iter().any(|flag| flag == "fuzzy");
                layout.header_flags = entry.flags;
                layout.header_text = Some(header);
            } else {
                let history = histories.remove(&index).filter(|_| entry.obsolete);
                document.entries.push(entry_from_rspolib(entry, history));
            }
        }
        if document.entries.is_empty() {
            return Err(AppError::parse("PO 文件为空或没有有效翻译条目"));
        }
        document.po_layout = Some(layout);
        Ok(document)
    }

    pub(crate) fn serialize_document(document: &PODocument) -> Result<String, AppError> {
        serialize_document(document)
    }
}

impl LocalizationFormat for PoFormat {
    fn format_id(&self) -> LocalizationFormatId {
        LocalizationFormatId::Po
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["po", "pot"]
    }

    fn parse(&self, content: &str) -> Result<UnifiedDocument, AppError> {
        Ok(UnifiedDocument {
            format: self.format_id(),
            document: Self::parse_document(content)?,
            format_metadata: None,
        })
    }

    fn serialize(&self, doc: &UnifiedDocument) -> Result<String, AppError> {
        Self::serialize_document(&doc.document)
    }
}

fn validate_encoding(header: &str) -> Result<(), AppError> {
    for (_, content_type) in header
        .lines()
        .filter_map(header_field)
        .filter(|(key, _)| key.eq_ignore_ascii_case("Content-Type"))
    {
        for parameter in content_type.split(';').skip(1) {
            if let Some((name, value)) = parameter.split_once('=') {
                let charset = value.trim().trim_matches('"');
                if name.trim().eq_ignore_ascii_case("charset")
                    && !charset.eq_ignore_ascii_case("utf-8")
                {
                    return Err(AppError::parse(format!(
                        "Unsupported PO charset {charset}; convert the document to UTF-8 first"
                    )));
                }
            }
        }
    }
    Ok(())
}

fn header_field(line: &str) -> Option<(&str, &str)> {
    let (key, value) = line.split_once(':')?;
    Some((key, value.trim()))
}

fn quoted_body(literal: &str) -> Option<&str> {
    let body = literal.strip_prefix('"')?.strip_suffix('"')?;
    let mut escaped = false;
    for byte in body.bytes() {
        if (byte == b'"' && !escaped) || matches!(byte, b'\r' | b'\n') {
            return None;
        }
        escaped = byte == b'\\' && !escaped;
    }
    (!escaped).then_some(body)
}

const PREVIOUS_FIELDS: [&str; 3] = ["msgctxt", "msgid", "msgid_plural"];

// A missing field index denotes a continuation of the preceding directive.
fn previous_part(line: &str) -> Option<(Option<usize>, &str)> {
    if line.contains(['\r', '\n']) {
        return None;
    }
    let rest = line.trim_ascii_start().strip_prefix("#~|")?;
    if !rest.starts_with(|c: char| c.is_ascii_whitespace()) {
        return None;
    }
    let directive = rest.trim_ascii();
    if directive.starts_with('"') {
        return Some((None, quoted_body(directive)?));
    }
    let (name, value) = directive.split_once(|c: char| c.is_ascii_whitespace())?;
    let index = PREVIOUS_FIELDS.iter().position(|field| *field == name)?;
    Some((Some(index), quoted_body(value.trim_ascii_start())?))
}

fn multiline_header_source(content: &str, line: usize) -> Option<Vec<String>> {
    let mut lines = content.lines().skip(line.saturating_sub(1));
    let first = lines.find(|line| {
        line.trim_start()
            .strip_prefix("msgstr")
            .is_some_and(|rest| rest.starts_with(char::is_whitespace))
    })?;
    let rest =
        lines.take_while(|line| line.trim().is_empty() || line.trim_start().starts_with('"'));
    let mut raw: Vec<_> = std::iter::once(first)
        .chain(rest)
        .map(str::to_owned)
        .collect();
    while raw.last().is_some_and(|line| line.trim().is_empty()) {
        raw.pop();
    }
    (raw.len() > 1).then_some(raw)
}

type ObsoleteHistories = BTreeMap<usize, Vec<String>>;

// rspolib 0.1.2 decodes these escapes incorrectly. Normalize only escaped characters
// in PO string literals, leaving an actual U+0011/U+0012 or a literal slash untouched.
fn fix_rspolib_escapes(value: &str) -> Cow<'_, str> {
    if !value.contains("\\v") && !value.contains("\\f") {
        return Cow::Borrowed(value);
    }
    let mut fixed = String::with_capacity(value.len());
    let mut chars = value.chars();
    while let Some(ch) = chars.next() {
        if ch != '\\' {
            fixed.push(ch);
        } else {
            match chars.next() {
                Some('v') => fixed.push('\u{b}'),
                Some('f') => fixed.push('\u{c}'),
                next => {
                    fixed.push('\\');
                    if let Some(ch) = next {
                        fixed.push(ch);
                    }
                }
            }
        }
    }
    Cow::Owned(fixed)
}

fn fix_po_literal_escapes(text: &str) -> Cow<'_, str> {
    if !text.contains("\\v") && !text.contains("\\f") {
        return Cow::Borrowed(text);
    }
    let mut fixed = String::with_capacity(text.len());
    for line in text.split_inclusive('\n') {
        let trimmed = line.trim_start();
        let directive = ["#~|", "#~", "#|"]
            .iter()
            .find_map(|&prefix| trimmed.strip_prefix(prefix))
            .map_or(trimmed, str::trim_start);
        if let Some(index) = directive.find('"') {
            let name = directive[..index].trim_end();
            if matches!(name, "" | "msgid" | "msgid_plural" | "msgstr" | "msgctxt")
                || (name.starts_with("msgstr[") && name.ends_with(']'))
            {
                let literal_start = line.len() - directive.len() + index;
                fixed.push_str(&line[..literal_start]);
                fixed.push_str(&fix_rspolib_escapes(&line[literal_start..]));
                continue;
            }
        }
        fixed.push_str(line);
    }
    Cow::Owned(fixed)
}

fn unescape_preserved(value: &str) -> Result<String, rspolib::errors::EscapingError> {
    unescape(&fix_rspolib_escapes(value)).map(Cow::into_owned)
}

fn references(mut rest: &str) -> Vec<(String, String)> {
    let mut refs = Vec::new();
    loop {
        rest = rest.trim_start();
        if rest.is_empty() {
            return refs;
        }
        // GNU gettext encloses filenames with spaces in FSI/PDI.
        if let Some((path, suffix)) = rest
            .strip_prefix('\u{2068}')
            .and_then(|value| value.split_once('\u{2069}'))
        {
            let end = suffix.find(char::is_whitespace).unwrap_or(suffix.len());
            let line = &suffix[..end];
            if line.is_empty()
                || line.strip_prefix(':').is_some_and(|line| {
                    !line.is_empty() && line.bytes().all(|c| c.is_ascii_digit())
                })
            {
                refs.push((
                    path.into(),
                    line.strip_prefix(':').unwrap_or_default().into(),
                ));
                rest = &suffix[end..];
                continue;
            }
        }
        let end = rest.find(char::is_whitespace).unwrap_or(rest.len());
        let value = &rest[..end];
        let (path, line) = value
            .rsplit_once(':')
            .filter(|(_, line)| line.bytes().all(|c| c.is_ascii_digit()))
            .unwrap_or((value, ""));
        refs.push((path.into(), line.into()));
        rest = &rest[end..];
    }
}

// rspolib removes the first empty msgid and folds its flags/metadata into a map.
// Keep such entries in the normal parser, which already handles PO quoting,
// continuations and validation. Track them by ordinal so no real msgid can collide.
fn parse_entries(content: &str) -> Result<(POFile, ObsoleteHistories), AppError> {
    let mut prepared = String::new();
    let mut copied = 0;
    let mut offset = 0;
    let mut entry_count = 0;
    let mut empty_starts = Vec::new();
    let mut histories = ObsoleteHistories::new();
    let mut occurrences: BTreeMap<usize, Vec<(String, String)>> = BTreeMap::new();
    let has_isolated_refs = content.contains('\u{2068}');
    let mut reference_lines: Vec<&str> = Vec::new();
    let mut seen_previous = [false; 3];
    for (line_index, line) in content.split_inclusive('\n').enumerate() {
        let trimmed = line.trim_start();
        let directive = trimmed
            .strip_prefix("#~")
            .filter(|rest| rest.starts_with(char::is_whitespace))
            .map_or(trimmed, str::trim_start);
        if let Some(value) = directive
            .strip_prefix("msgid")
            .filter(|rest| rest.starts_with(char::is_whitespace))
        {
            if reference_lines.iter().any(|line| line.contains('\u{2068}')) {
                occurrences.insert(
                    entry_count,
                    reference_lines
                        .iter()
                        .flat_map(|line| references(line))
                        .collect(),
                );
            }
            reference_lines.clear();
            if value.trim() == "\"\"" {
                let inside_quotes = offset + line.len() - value.trim_start().len() + 1;
                prepared.push_str(&content[copied..inside_quotes]);
                prepared.push('_');
                copied = inside_quotes;
                empty_starts.push(entry_count);
            }
            entry_count += 1;
            seen_previous.fill(false);
        } else if has_isolated_refs
            && let Some(rest) = directive
                .strip_prefix("#:")
                .filter(|rest| rest.starts_with(char::is_whitespace))
        {
            reference_lines.push(rest);
        } else if let Some(rest) = trimmed.strip_prefix("#~|") {
            let raw = line.trim_end_matches(['\r', '\n']);
            let Some((field, _)) = previous_part(raw) else {
                return Err(AppError::parse(format!(
                    "PO 第 {} 行的 #~| 历史字段缺少有效的双引号字符串",
                    line_index + 1
                )));
            };
            if let Some(index) = field
                && std::mem::replace(&mut seen_previous[index], true)
            {
                return Err(AppError::parse(format!(
                    "PO 第 {} 行包含重复的 #~| 历史字段",
                    line_index + 1
                )));
            }
            histories
                .entry(entry_count)
                .or_default()
                .push(raw.to_owned());
            // rspolib expects exactly one space between #| and the previous keyword.
            let marker = offset + line.len() - trimmed.len();
            prepared.push_str(&content[copied..marker]);
            prepared.push_str("#| ");
            copied = offset + line.len() - rest.trim_ascii_start().len();
        }
        offset += line.len();
    }
    if entry_count == 0 {
        return Err(AppError::parse("PO 文件为空或没有有效翻译条目"));
    }
    let input = if copied == 0 {
        content
    } else {
        prepared.push_str(&content[copied..]);
        &prepared
    };
    let corrected = fix_po_literal_escapes(input);
    let mut file = pofile(corrected.as_ref()).map_err(|e| AppError::parse(e.to_string()))?;
    for index in empty_starts {
        let entry = file
            .entries
            .get_mut(index)
            .filter(|entry| entry.msgid.starts_with('_'))
            .ok_or_else(|| AppError::parse("PO 条目与原文位置不一致"))?;
        entry.msgid.remove(0);
    }
    for (index, refs) in occurrences {
        if let Some(entry) = file.entries.get_mut(index) {
            entry.occurrences = refs;
        }
    }
    Ok((file, histories))
}

fn entry_from_rspolib(entry: RspolibEntry, obsolete_history: Option<Vec<String>>) -> POEntry {
    POEntry {
        comments: entry
            .comment
            .map(|v| v.lines().map(str::to_owned).collect())
            .unwrap_or_default(),
        translator_comments: entry.tcomment.unwrap_or_default(),
        empty_msgctxt: (entry.msgctxt.as_deref() == Some("")).then_some(true),
        msgctxt: entry.msgctxt.unwrap_or_default(),
        msgid: entry.msgid,
        msgstr: entry.msgstr.unwrap_or_default(),
        line_start: entry.linenum,
        msgid_plural: entry.msgid_plural,
        msgstr_plural: entry.msgstr_plural,
        flags: entry.flags,
        occurrences: entry.occurrences,
        obsolete: entry.obsolete,
        previous_msgid: entry.previous_msgid,
        previous_msgid_plural: entry.previous_msgid_plural,
        previous_msgctxt: entry.previous_msgctxt,
        obsolete_history,
    }
}

// Keep values verbatim: the library formatter trims translations and wraps
// comments/references incorrectly. PO does not require physical line wrapping.
fn quoted(value: &str) -> String {
    let mut output = String::from("\"");
    for ch in value.chars() {
        match ch {
            '\\' => output.push_str("\\\\"),
            '"' => output.push_str("\\\""),
            '\n' => output.push_str("\\n"),
            '\r' => output.push_str("\\r"),
            '\t' => output.push_str("\\t"),
            '\u{b}' => output.push_str("\\v"),
            '\u{c}' => output.push_str("\\f"),
            _ => output.push(ch),
        }
    }
    output.push('"');
    output
}

fn field(output: &mut String, prefix: &str, name: &str, value: &str) {
    output.push_str(&format!("{prefix}{name} {}\n", quoted(value)));
}

fn comment(output: &mut String, prefix: &str, value: &str) {
    for line in value.split('\n') {
        output.push_str(prefix);
        output.push_str(line);
        output.push('\n');
    }
}

fn source_lines(output: &mut String, lines: &[String]) {
    for line in lines {
        output.push_str(line);
        output.push('\n');
    }
}

fn write_previous(output: &mut String, entry: &POEntry) -> Result<(), AppError> {
    let values = [
        entry.previous_msgctxt.as_deref(),
        entry.previous_msgid.as_deref(),
        entry.previous_msgid_plural.as_deref(),
    ];
    if entry.obsolete
        && let Some(lines) = &entry.obsolete_history
    {
        let invalid = || AppError::validation("无效的 PO 废弃条目历史字段");
        let mut encoded: [Option<String>; 3] = Default::default();
        let mut current = None;
        for line in lines {
            let (field, fragment) = previous_part(line).ok_or_else(invalid)?;
            if let Some(index) = field {
                current = Some(index);
                if encoded[index].replace(String::new()).is_some() {
                    return Err(AppError::validation("重复的 PO 废弃条目历史字段"));
                }
            }
            let value = current
                .and_then(|index| encoded[index].as_mut())
                .ok_or_else(invalid)?;
            value.push_str(fragment);
        }
        let mut matches = true;
        for (raw, value) in encoded.iter().zip(values) {
            let decoded = raw
                .as_deref()
                .map(unescape_preserved)
                .transpose()
                .map_err(|_| invalid())?;
            matches &= decoded.as_deref() == value;
        }
        if matches {
            source_lines(output, lines);
            return Ok(());
        }
    }
    let prefix = if entry.obsolete { "#~| " } else { "#| " };
    for (name, value) in PREVIOUS_FIELDS.into_iter().zip(values) {
        if let Some(value) = value {
            field(output, prefix, name, value);
        }
    }
    Ok(())
}

fn header_text(document: &PODocument, original: &str) -> String {
    let mut result = String::new();
    let mut pending = document.metadata.clone();
    for line in original.split_inclusive('\n') {
        if let Some((key, original_value)) = header_field(line) {
            if !document.metadata.contains_key(key) {
                continue;
            }
            if let Some(value) = pending.remove(key)
                && value != original_value
            {
                result.push_str(&format!("{key}: {value}"));
                if line.ends_with('\n') {
                    result.push('\n');
                }
                continue;
            }
        }
        result.push_str(line);
    }
    for (key, value) in pending {
        if !result.is_empty() && !result.ends_with('\n') {
            result.push('\n');
        }
        result.push_str(&format!("{key}: {value}\n"));
    }
    result
}

fn write_header_translation(
    output: &mut String,
    metadata: &str,
    source: Option<&[String]>,
) -> Result<(), AppError> {
    validate_encoding(metadata)?;
    let Some(lines) = source else {
        field(output, "", "msgstr", metadata);
        return Ok(());
    };
    let invalid = || AppError::validation("无效的 PO 元信息头原始行");
    if lines.iter().any(|line| line.contains(['\r', '\n'])) {
        return Err(invalid());
    }
    let (first, continuations) = lines.split_first().ok_or_else(invalid)?;
    let literal = first
        .trim()
        .strip_prefix("msgstr")
        .filter(|rest| rest.starts_with([' ', '\t']))
        .ok_or_else(invalid)?;
    let mut encoded = quoted_body(literal.trim_start())
        .ok_or_else(invalid)?
        .to_owned();
    for line in continuations {
        if !line.trim().is_empty() {
            encoded.push_str(quoted_body(line.trim()).ok_or_else(invalid)?);
        }
    }
    if unescape_preserved(&encoded).map_err(|_| invalid())? == metadata {
        source_lines(output, lines);
    } else {
        field(output, "", "msgstr", "");
        for line in metadata.split_inclusive('\n') {
            output.push_str(&quoted(line));
            output.push('\n');
        }
    }
    Ok(())
}

fn serialize_document(document: &PODocument) -> Result<String, AppError> {
    let mut output = String::new();
    let layout = document.po_layout.as_ref();
    if layout.is_some_and(|layout| layout.bom) {
        output.push('\u{feff}');
    }
    if let Some(header) = &document.header {
        comment(&mut output, "# ", header);
    }
    let has_header = layout.is_none_or(|layout| layout.header_text.is_some())
        || !document.metadata.is_empty()
        || document.metadata_is_fuzzy;
    if has_header {
        let mut flags = layout
            .map(|layout| layout.header_flags.clone())
            .unwrap_or_default();
        if document.metadata_is_fuzzy {
            if !flags.iter().any(|flag| flag == "fuzzy") {
                flags.push("fuzzy".into());
            }
        } else {
            flags.retain(|flag| flag != "fuzzy");
        }
        if !flags.is_empty() {
            comment(&mut output, "#, ", &flags.join(", "));
        }
        field(&mut output, "", "msgid", "");
        let original = layout
            .and_then(|layout| layout.header_text.as_deref())
            .unwrap_or_default();
        let metadata = header_text(document, original);
        write_header_translation(
            &mut output,
            &metadata,
            layout.and_then(|layout| layout.header_lines.as_deref()),
        )?;
    }
    for (index, entry) in document.entries.iter().enumerate() {
        if has_header || index != 0 {
            output.push('\n');
        }
        if !entry.translator_comments.is_empty() {
            comment(&mut output, "# ", &entry.translator_comments);
        }
        for text in &entry.comments {
            comment(&mut output, "#. ", text);
        }
        for (file, line) in &entry.occurrences {
            let file = if file.contains(char::is_whitespace) {
                format!("\u{2068}{file}\u{2069}")
            } else {
                file.clone()
            };
            comment(
                &mut output,
                "#: ",
                &if line.is_empty() {
                    file
                } else {
                    format!("{file}:{line}")
                },
            );
        }
        if !entry.flags.is_empty() {
            comment(&mut output, "#, ", &entry.flags.join(", "));
        }
        write_previous(&mut output, entry)?;
        let prefix = if entry.obsolete { "#~ " } else { "" };
        if !entry.msgctxt.is_empty() || entry.empty_msgctxt == Some(true) {
            field(&mut output, prefix, "msgctxt", &entry.msgctxt);
        }
        field(&mut output, prefix, "msgid", &entry.msgid);
        if let Some(plural) = &entry.msgid_plural {
            field(&mut output, prefix, "msgid_plural", plural);
            for (index, value) in entry.msgstr_plural.iter().enumerate() {
                field(&mut output, prefix, &format!("msgstr[{index}]"), value);
            }
            if entry.msgstr_plural.is_empty() {
                field(&mut output, prefix, "msgstr[0]", "");
            }
        } else {
            field(&mut output, prefix, "msgstr", &entry.msgstr);
        }
    }
    Ok(if layout.is_some_and(|layout| layout.crlf) {
        output.replace('\n', "\r\n")
    } else {
        output
    })
}
