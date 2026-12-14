//! CSV localization tables with position-based translation updates.

use std::collections::HashMap;

use csv::{ReaderBuilder, StringRecord, Terminator, WriterBuilder};
use serde::{Deserialize, Serialize};

use super::{LocalizationFormat, LocalizationFormatId, UnifiedDocument};
use crate::error::AppError;
use crate::services::po_parser::{PODocument, POEntry};

pub(crate) struct CsvFormat;

const CONTEXT_HEADERS: &[&str] = &["key", "id", "context", "msgctxt"];
const SOURCE_HEADERS: &[&str] = &["source", "src", "original", "msgid", "en", "原文"];
const TARGET_HEADERS: &[&str] = &[
    "target",
    "translation",
    "translated",
    "msgstr",
    "zh",
    "zh-cn",
    "译文",
];
const COMMENT_HEADERS: &[&str] = &["comment", "note", "notes", "description", "备注", "注释"];

#[derive(Serialize, Deserialize)]
struct Columns {
    context: Option<usize>,
    source: usize,
    target: Option<usize>,
    comment: Option<usize>,
}

#[derive(Serialize, Deserialize)]
struct CsvRow {
    line: usize,
    cells: Vec<String>,
}

#[derive(Serialize, Deserialize)]
struct CsvMetadata {
    bom: bool,
    headers: Vec<String>,
    columns: Columns,
    rows: Vec<CsvRow>,
}

fn column(headers: &StringRecord, aliases: &[&str]) -> Option<usize> {
    aliases.iter().find_map(|alias| {
        headers
            .iter()
            .position(|header| header.trim().eq_ignore_ascii_case(alias))
    })
}

fn target_matches_language(header: &str, language: Option<&str>) -> bool {
    let Some(language) = language else {
        return true;
    };
    let language = language.to_ascii_lowercase();
    match header.trim().to_ascii_lowercase().as_str() {
        "zh" => language == "zh" || language.starts_with("zh-"),
        "zh-cn" => matches!(language.as_str(), "zh-cn" | "zh-hans"),
        _ => true,
    }
}

fn csv_error(error: csv::Error) -> AppError {
    AppError::parse(format!("CSV 读写失败: {error}"))
}

fn line_breaks(bytes: &[u8]) -> usize {
    bytes
        .iter()
        .enumerate()
        .filter(|(index, byte)| {
            **byte == b'\n' || (**byte == b'\r' && bytes.get(index + 1) != Some(&b'\n'))
        })
        .count()
}

// The csv reader accepts EOF inside a quoted field. Check its field delimiters before decoding.
fn validate_quotes(bytes: &[u8]) -> Result<(), AppError> {
    if !bytes.contains(&b'"') {
        return Ok(());
    }
    let mut input = bytes.iter().copied().peekable();
    let mut field_start = true;
    let mut quoted_from = None;
    let mut line = 1usize;
    while let Some(byte) = input.next() {
        match byte {
            b'"' if quoted_from.is_some() => {
                if input.next_if_eq(&b'"').is_none() {
                    quoted_from = None;
                }
            }
            b'"' if field_start => {
                quoted_from = Some(line);
                field_start = false;
            }
            b'\r' | b'\n' => {
                if byte == b'\r' {
                    input.next_if_eq(&b'\n');
                }
                line += 1;
                field_start = quoted_from.is_none();
            }
            b',' => field_start = quoted_from.is_none(),
            _ => field_start = false,
        }
    }
    match quoted_from {
        Some(start) => Err(AppError::parse(format!(
            "CSV 字段引号未闭合 (line: {start})"
        ))),
        None => Ok(()),
    }
}

impl LocalizationFormat for CsvFormat {
    fn format_id(&self) -> LocalizationFormatId {
        LocalizationFormatId::Csv
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["csv"]
    }

    fn parse(&self, content: &str) -> Result<UnifiedDocument, AppError> {
        let without_bom = content.strip_prefix('\u{feff}');
        let bytes = without_bom.unwrap_or(content).as_bytes();
        validate_quotes(bytes)?;
        // Validate widths below using the physical record start, including CRLF and blank lines.
        let mut reader = ReaderBuilder::new().flexible(true).from_reader(bytes);
        let headers = reader.headers().map_err(csv_error)?;
        if headers.is_empty() || headers.iter().all(|header| header.trim().is_empty()) {
            return Err(AppError::parse("CSV 文件为空或缺少表头"));
        }
        let columns = Columns {
            context: column(headers, CONTEXT_HEADERS),
            source: column(headers, SOURCE_HEADERS).ok_or_else(|| {
                AppError::parse(format!(
                    "CSV 缺少可识别的原文列，支持的表头：{}",
                    SOURCE_HEADERS.join(", ")
                ))
            })?,
            target: column(headers, TARGET_HEADERS),
            comment: column(headers, COMMENT_HEADERS),
        };
        let mut metadata = CsvMetadata {
            bom: without_bom.is_some(),
            headers: headers.iter().map(str::to_owned).collect(),
            columns,
            rows: Vec::new(),
        };
        let columns = &metadata.columns;
        let mut entries = Vec::new();
        let mut record = StringRecord::new();
        let mut previous_start = 0;
        let mut line = 1;
        loop {
            let offset = usize::try_from(reader.position().byte())
                .map_err(|_| AppError::parse("无法定位 CSV 行"))?;
            // The reader cursor can precede the LF of a CRLF pair or an empty line.
            let start = offset
                + bytes[offset..]
                    .iter()
                    .take_while(|&&byte| matches!(byte, b'\r' | b'\n'))
                    .count();
            line += line_breaks(&bytes[previous_start..start]);
            previous_start = start;
            if metadata.headers.len() == 1 {
                let pending_lf =
                    offset > 0 && bytes[offset - 1] == b'\r' && bytes.get(offset) == Some(&b'\n');
                let empty_count = line_breaks(&bytes[offset + usize::from(pending_lf)..start]);
                for empty_line in (line - empty_count)..line {
                    entries.push(POEntry {
                        line_start: empty_line,
                        ..Default::default()
                    });
                    metadata.rows.push(CsvRow {
                        line: empty_line,
                        cells: vec![String::new()],
                    });
                }
            }
            if !reader.read_record(&mut record).map_err(csv_error)? {
                break;
            }
            if record.len() != metadata.headers.len() {
                return Err(AppError::parse(format!(
                    "CSV 记录列数不匹配 (line: {line})：预期 {} 列，实际 {} 列",
                    metadata.headers.len(),
                    record.len()
                )));
            }
            let optional_cell =
                |index: Option<usize>| index.and_then(|index| record.get(index)).unwrap_or("");
            let comment = optional_cell(columns.comment);
            entries.push(POEntry {
                msgctxt: optional_cell(columns.context).into(),
                msgid: record[columns.source].to_owned(),
                msgstr: optional_cell(columns.target).into(),
                comments: if comment.is_empty() {
                    vec![]
                } else {
                    vec![comment.into()]
                },
                line_start: line,
                ..Default::default()
            });
            metadata.rows.push(CsvRow {
                line,
                cells: record.iter().map(str::to_owned).collect(),
            });
        }

        Ok(UnifiedDocument {
            format: self.format_id(),
            document: PODocument {
                entries,
                ..Default::default()
            },
            format_metadata: Some(serde_json::to_string(&metadata)?),
        })
    }

    fn serialize(&self, doc: &UnifiedDocument) -> Result<String, AppError> {
        let raw = doc
            .format_metadata
            .as_deref()
            .ok_or_else(|| AppError::validation("缺少 CSV 原始表格结构，无法保存"))?;
        let mut table: CsvMetadata = serde_json::from_str(raw)?;
        let width = table.headers.len();
        let target = table.columns.target;
        if table.columns.source >= width
            || target.is_some_and(|index| index >= width || index == table.columns.source)
            || table.rows.iter().any(|row| row.cells.len() != width)
        {
            return Err(AppError::validation("CSV 列位置与原始表格结构不一致"));
        }
        // A named language column belongs to that language. Keep its original cells when
        // deriving an export for a different language and select the new target on reimport.
        let target = target.filter(|&index| {
            target_matches_language(
                &table.headers[index],
                doc.document.metadata.get("Language").map(String::as_str),
            )
        });

        let mut translations = HashMap::with_capacity(doc.document.entries.len());
        for entry in &doc.document.entries {
            if translations
                .insert(entry.line_start, entry.msgstr.as_str())
                .is_some()
            {
                return Err(AppError::validation(format!(
                    "CSV 译文行号重复: {}",
                    entry.line_start
                )));
            }
        }

        if target.is_none() {
            table.headers.push("target".into());
        }
        let output = if table.bom {
            "\u{feff}".as_bytes().to_vec()
        } else {
            Vec::new()
        };
        let mut writer = WriterBuilder::new()
            .terminator(Terminator::CRLF)
            .from_writer(output);
        writer.write_record(&table.headers).map_err(csv_error)?;
        for mut row in table.rows {
            let translation = translations.remove(&row.line);
            match (target, translation) {
                (Some(index), Some(value)) => value.clone_into(&mut row.cells[index]),
                (None, value) => row.cells.push(value.unwrap_or_default().into()),
                (Some(_), None) => {}
            }
            writer.write_record(&row.cells).map_err(csv_error)?;
        }
        if !translations.is_empty() {
            return Err(AppError::validation("有译文无法对应到原始 CSV 行"));
        }
        let bytes = writer
            .into_inner()
            .map_err(|error| AppError::Io(error.into_error()))?;
        String::from_utf8(bytes).map_err(|error| AppError::parse(error.to_string()))
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn a_different_target_language_preserves_the_original_named_language_column() {
        let source = "key,en,zh-CN\r\nmenu,Open,打开\r\nmap,Map,地图\r\n";
        let mut doc = CsvFormat.parse(source).unwrap();
        doc.document.metadata.insert("Language".into(), "ja".into());
        doc.document.entries[0].msgstr = "開く".into();
        doc.document.entries[1].msgstr.clear();
        let output = CsvFormat.serialize(&doc).unwrap();
        assert_eq!(
            output,
            "key,en,zh-CN,target\r\nmenu,Open,打开,開く\r\nmap,Map,地图,\r\n"
        );
        let exported = CsvFormat.parse(&output).unwrap();
        assert_eq!(exported.document.entries[0].msgstr, "開く");
        assert!(exported.document.entries[1].msgstr.is_empty());

        doc.document
            .metadata
            .insert("Language".into(), "zh-Hans".into());
        doc.document.entries[0].msgstr = "开启".into();
        doc.document.entries[1].msgstr = "地图".into();
        assert_eq!(
            CsvFormat.serialize(&doc).unwrap(),
            "key,en,zh-CN\r\nmenu,Open,开启\r\nmap,Map,地图\r\n"
        );
    }

    #[test]
    fn reads_standard_columns_and_updates_by_row_even_with_duplicate_keys() {
        let input =
            "key,source,target,comment\nrepeat,First,Un,tooltip\nrepeat,Second,Deux,title\n";
        let mut doc = CsvFormat.parse(input).unwrap();
        let entries = &mut doc.document.entries;
        assert_eq!(entries[0].msgctxt, "repeat");
        assert_eq!(entries[0].msgid, "First");
        assert_eq!(entries[0].msgstr, "Un");
        assert_eq!(entries[0].comments, ["tooltip"]);
        assert_eq!(entries[1].line_start, 3);

        entries.swap(0, 1);
        entries[0].msgstr.clear();
        entries[1].msgstr = "一".into();
        assert_eq!(
            CsvFormat.serialize(&doc).unwrap(),
            "key,source,target,comment\r\nrepeat,First,一,tooltip\r\nrepeat,Second,,title\r\n"
        );
    }

    #[test]
    fn preserves_chinese_headers_and_utf8_bom() {
        let input = "\u{feff} 原文 ,译文,备注\r\n开始,Start,主菜单\r\n";
        let mut doc = CsvFormat.parse(input).unwrap();
        assert_eq!(doc.document.entries[0].msgid, "开始");
        assert_eq!(doc.document.entries[0].comments, ["主菜单"]);
        doc.document.entries[0].msgstr = "Begin".into();
        assert_eq!(
            CsvFormat.serialize(&doc).unwrap(),
            "\u{feff} 原文 ,译文,备注\r\n开始,Begin,主菜单\r\n"
        );
    }

    #[test]
    fn appends_target_after_custom_columns_and_preserves_original_cells() {
        let mut doc = CsvFormat
            .parse(
                "KEY, Source ,speaker,scene,max_length\nintro,  Hello  ,Ada,2,24\n,,narrator,3,0\n",
            )
            .unwrap();
        doc.document.entries[0].msgstr = "您好".into();
        assert_eq!(
            CsvFormat.serialize(&doc).unwrap(),
            "KEY, Source ,speaker,scene,max_length,target\r\nintro,  Hello  ,Ada,2,24,您好\r\n,,narrator,3,0,\r\n"
        );
        let simple = CsvFormat.parse("key,source\nmenu,Open\n").unwrap();
        assert_eq!(
            CsvFormat.serialize(&simple).unwrap(),
            "key,source,target\r\nmenu,Open,\r\n"
        );
    }

    #[test]
    fn preserves_escaped_fields_and_multiline_cells_outside_target() {
        let input = "id,src,zh-cn,notes,speaker\r\nmenu,\"Say, \"\"Hi\"\"\nthen wait\",你好,\"line 1\r\nline 2\",\"Speaker, A\"\r\nnext,Done,,single,Ada\r\n";
        let mut doc = CsvFormat.parse(input).unwrap();
        assert_eq!(doc.document.entries[0].msgid, "Say, \"Hi\"\nthen wait");
        assert_eq!(doc.document.entries[0].comments, ["line 1\r\nline 2"]);
        assert_eq!(doc.document.entries[1].line_start, 5);
        doc.document.entries[0].msgstr = "他说：\"你好\",\n请等一下".into();
        let output = CsvFormat.serialize(&doc).unwrap();
        assert_eq!(
            output,
            input.replace(",你好,", ",\"他说：\"\"你好\"\",\n请等一下\",")
        );
        assert_eq!(
            CsvFormat.parse(&output).unwrap().document.entries[0].msgstr,
            doc.document.entries[0].msgstr
        );
    }

    #[test]
    fn reports_missing_headers_and_invalid_record_width() {
        for input in ["", "\u{feff}", ",  ,\n"] {
            assert!(
                CsvFormat
                    .parse(input)
                    .unwrap_err()
                    .to_string()
                    .contains("缺少表头")
            );
        }
        let missing_source = CsvFormat
            .parse("key,text\nopen,Open\n")
            .unwrap_err()
            .to_string();
        for name in SOURCE_HEADERS {
            assert!(missing_source.contains(name));
        }
        assert!(CsvFormat.parse("key,source,target\nkey,Open\n").is_err());
    }

    #[test]
    fn rejects_unclosed_quotes_at_the_physical_start_of_the_field() {
        for (input, line) in [
            (
                "key,source,target\r\n1,good,\"open\r\n2,second,target\r\n",
                2,
            ),
            ("\u{feff}source,\"unfinished header", 1),
            ("source,target\r\n\"two\r\nlines\",\"open\"\"\rnext", 3),
            ("source,target\nfirst,ok\n\nsecond,\"", 4),
        ] {
            let error = CsvFormat.parse(input).unwrap_err().to_string();
            assert!(error.contains("引号未闭合"), "{error}");
            assert!(error.contains(&format!("line: {line}")), "{error}");
        }
    }

    #[test]
    fn reports_invalid_width_at_the_physical_start_of_the_record() {
        for (input, line) in [
            ("key,source,target\r\n1,x", 2),
            ("key,source,target\r\n1,\"two\r\nlines\",ok\r\n\r\n2,x", 5),
            ("key,source,target\r1,x,ok\r2,x", 3),
        ] {
            let error = CsvFormat.parse(input).unwrap_err().to_string();
            assert!(error.contains(&format!("line: {line}")), "{error}");
            assert!(error.contains("预期 3 列，实际 2 列"), "{error}");
        }
    }

    #[test]
    fn editing_a_quoted_multiline_target_keeps_the_following_record() {
        let input = "key,source,target\r\n1,good,\"one\r\ntwo, \"\"quoted\"\"\"\r\n2,second,target";
        let mut doc = CsvFormat.parse(input).unwrap();
        assert_eq!(doc.document.entries[0].msgstr, "one\r\ntwo, \"quoted\"");
        assert_eq!(doc.document.entries[1].line_start, 4);
        doc.document.entries[0].msgstr = "new\"value".into();
        let saved = CsvFormat.serialize(&doc).unwrap();
        assert_eq!(
            saved,
            "key,source,target\r\n1,good,\"new\"\"value\"\r\n2,second,target\r\n"
        );
        let reread = CsvFormat.parse(&saved).unwrap();
        assert_eq!(reread.document.entries.len(), 2);
        assert_eq!(reread.document.entries[1].msgstr, "target");
    }

    #[test]
    fn rejects_stale_or_duplicate_row_positions() {
        let mut doc = CsvFormat
            .parse("key,en,zh\nrow,First,一\nrow,Second,二\n")
            .unwrap();
        doc.document.entries[0].line_start = 200;
        assert!(
            CsvFormat
                .serialize(&doc)
                .unwrap_err()
                .to_string()
                .contains("无法对应")
        );
        doc.document.entries[0].line_start = doc.document.entries[1].line_start;
        assert!(
            CsvFormat
                .serialize(&doc)
                .unwrap_err()
                .to_string()
                .contains("行号重复")
        );
    }

    #[test]
    fn mixed_record_terminators_keep_each_row_addressable() {
        for input in [
            "source\nFirst\r\nSecond\rThird\n",
            "source\rFirst\rSecond\rThird\r",
        ] {
            let mut doc = CsvFormat.parse(input).unwrap();
            let lines: Vec<_> = doc
                .document
                .entries
                .iter()
                .map(|entry| entry.line_start)
                .collect();
            assert_eq!(lines, [2, 3, 4]);
            doc.document.entries[2].msgstr = "三".into();
            assert_eq!(
                CsvFormat.serialize(&doc).unwrap(),
                "source,target\r\nFirst,\r\nSecond,\r\nThird,三\r\n"
            );
        }
    }

    #[test]
    fn preserves_empty_single_column_records_between_and_after_data_rows() {
        let doc = CsvFormat.parse("source\r\n\r\nA\r\n\r\nB\r\n\r\n").unwrap();
        let lines: Vec<_> = doc
            .document
            .entries
            .iter()
            .map(|entry| entry.line_start)
            .collect();
        assert_eq!(lines, [2, 3, 4, 5, 6]);
        assert_eq!(
            CsvFormat.serialize(&doc).unwrap(),
            "source,target\r\n,\r\nA,\r\n,\r\nB,\r\n,\r\n"
        );
    }
}
