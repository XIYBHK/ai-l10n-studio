//! JSON object adapter. Ordered objects and opaque JSON values survive export.

use std::{collections::BTreeMap, fmt};

use indexmap::IndexMap;
use serde::{Deserialize, Deserializer, Serialize, de};
use serde_json::value::RawValue;

use super::{LocalizationFormat, LocalizationFormatId, UnifiedDocument};
use crate::error::AppError;
use crate::services::po_parser::{PODocument, POEntry};

pub(crate) struct JsonFormat;

#[derive(Serialize)]
#[serde(untagged)]
enum Node<'a> {
    Object(IndexMap<String, Node<'a>>),
    Strings(Vec<Text<'a>>),
    Text(Text<'a>),
    Opaque(&'a RawValue),
}

#[derive(Serialize)]
#[serde(transparent)]
struct Text<'a> {
    value: String,
    #[serde(skip)]
    raw: &'a RawValue,
}

impl<'a> Text<'a> {
    fn parse(raw: &'a RawValue) -> Result<Self, AppError> {
        Ok(Self {
            value: decode(raw.get())?,
            raw,
        })
    }
}

impl<'a> Node<'a> {
    fn parse(raw: &'a RawValue, depth: usize) -> Result<Self, AppError> {
        if depth > 128 {
            return Err(AppError::parse("JSON 对象嵌套层级过深"));
        }
        let text = raw.get();
        Ok(match text.as_bytes().first() {
            Some(b'{') => {
                let RawObject(fields) = decode(text)?;
                let children = fields
                    .into_iter()
                    .map(|(key, raw)| Ok((key, Self::parse(raw, depth + 1)?)))
                    .collect::<Result<IndexMap<_, _>, AppError>>()?;
                Self::Object(children)
            }
            Some(b'"') => Self::Text(Text::parse(raw)?),
            Some(b'[') => {
                let elements: Vec<&RawValue> = decode(text)?;
                if elements
                    .iter()
                    .all(|element| element.get().starts_with('"'))
                {
                    Self::Strings(
                        elements
                            .into_iter()
                            .map(Text::parse)
                            .collect::<Result<_, _>>()?,
                    )
                } else {
                    Self::Opaque(raw)
                }
            }
            _ => Self::Opaque(raw),
        })
    }

    fn visit_strings(&mut self, path: &mut String, visit: &mut impl FnMut(&str, &mut Text<'a>)) {
        let prefix = path.len();
        match self {
            Self::Object(fields) => {
                for (key, child) in fields {
                    push_segment(path, key);
                    child.visit_strings(path, visit);
                    path.truncate(prefix);
                }
            }
            Self::Strings(strings) => {
                for (index, value) in strings.iter_mut().enumerate() {
                    push_segment(path, &index.to_string());
                    visit(path, value);
                    path.truncate(prefix);
                }
            }
            Self::Text(value) => visit(path, value),
            Self::Opaque(_) => {}
        }
    }
}

fn push_segment(path: &mut String, segment: &str) {
    if !path.is_empty() {
        path.push('.');
    }
    if segment.is_empty() {
        path.push_str(r"\e");
    }
    for character in segment.chars() {
        if matches!(character, '.' | '\\') {
            path.push('\\');
        }
        path.push(character);
    }
}

// Read map entries in their original order without converting untouched numbers to floats.
struct RawObject<'a>(IndexMap<String, &'a RawValue>);

impl<'de> Deserialize<'de> for RawObject<'de> {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        struct Ordered;
        impl<'de> de::Visitor<'de> for Ordered {
            type Value = RawObject<'de>;

            fn expecting(&self, formatter: &mut fmt::Formatter<'_>) -> fmt::Result {
                formatter.write_str("an object with unique keys")
            }

            fn visit_map<M: de::MapAccess<'de>>(self, mut map: M) -> Result<Self::Value, M::Error> {
                let mut fields = IndexMap::new();
                while let Some((key, value)) = map.next_entry::<String, &'de RawValue>()? {
                    match fields.entry(key) {
                        indexmap::map::Entry::Vacant(entry) => {
                            entry.insert(value);
                        }
                        indexmap::map::Entry::Occupied(entry) => {
                            return Err(de::Error::custom(format!(
                                "JSON 对象包含重复键: {}",
                                entry.key()
                            )));
                        }
                    }
                }
                Ok(RawObject(fields))
            }
        }
        deserializer.deserialize_map(Ordered)
    }
}

fn decode<'a, T: Deserialize<'a>>(content: &'a str) -> Result<T, AppError> {
    serde_json::from_str(content)
        .map_err(|error| AppError::parse(format!("JSON 格式无效: {error}")))
}

fn parse_root(content: &str) -> Result<Node<'_>, AppError> {
    let raw: &RawValue = decode(content)?;
    if !raw.get().starts_with('{') {
        return Err(AppError::parse("JSON 根节点必须是对象"));
    }
    Node::parse(raw, 0)
}

impl LocalizationFormat for JsonFormat {
    fn format_id(&self) -> LocalizationFormatId {
        LocalizationFormatId::Json
    }

    fn extensions(&self) -> &'static [&'static str] {
        &["json"]
    }

    fn parse(&self, content: &str) -> Result<UnifiedDocument, AppError> {
        let content = content.trim_start_matches('\u{feff}');
        let mut root = parse_root(content)?;
        let mut entries = Vec::new();
        let mut cursor = 0;
        let mut line = 1;
        root.visit_strings(&mut String::new(), &mut |key, source| {
            // Raw string slices borrow this buffer, and traversal follows file order.
            let offset = source.raw.get().as_ptr().addr() - content.as_ptr().addr();
            line += content.as_bytes()[cursor..offset]
                .iter()
                .filter(|byte| **byte == b'\n')
                .count();
            cursor = offset;
            entries.push(POEntry {
                msgctxt: key.to_owned(),
                msgid: std::mem::take(&mut source.value),
                line_start: line,
                ..Default::default()
            });
        });
        Ok(UnifiedDocument {
            format: self.format_id(),
            document: PODocument {
                entries,
                ..Default::default()
            },
            format_metadata: Some(content.to_owned()),
        })
    }

    fn serialize(&self, doc: &UnifiedDocument) -> Result<String, AppError> {
        let original = doc
            .format_metadata
            .as_deref()
            .ok_or_else(|| AppError::validation("缺少 JSON 原始结构，无法保存"))?;
        let mut root = parse_root(original)?;
        let mut translations = BTreeMap::new();
        for entry in &doc.document.entries {
            if entry.msgstr.is_empty() {
                continue;
            }
            if translations
                .insert(entry.msgctxt.as_str(), entry.msgstr.as_str())
                .is_some()
            {
                return Err(AppError::validation(format!(
                    "JSON 译文定位键重复: {}",
                    entry.msgctxt
                )));
            }
        }
        root.visit_strings(&mut String::new(), &mut |key, value| {
            if let Some(translation) = translations.remove(key) {
                translation.clone_into(&mut value.value);
            }
        });
        if let Some((key, _)) = translations.first_key_value() {
            return Err(AppError::validation(format!(
                "JSON 译文定位键不存在: {key}"
            )));
        }
        let mut output = serde_json::to_string_pretty(&root)?;
        output.push('\n');
        Ok(output)
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn preserves_flat_keys_in_order_and_falls_back_to_untranslated_strings() {
        let mut doc = JsonFormat
            .parse(r#"{"z":"Close","a":"Open","empty":""}"#)
            .unwrap();
        assert_eq!(
            doc.document
                .entries
                .iter()
                .map(|e| (e.msgctxt.as_str(), e.msgid.as_str()))
                .collect::<Vec<_>>(),
            [("z", "Close"), ("a", "Open"), ("empty", "")]
        );
        assert!(
            doc.document
                .entries
                .iter()
                .all(|entry| entry.msgstr.is_empty())
        );
        doc.document.entries[1].msgstr = "打开".into();
        assert_eq!(
            JsonFormat.serialize(&doc).unwrap(),
            "{\n  \"z\": \"Close\",\n  \"a\": \"打开\",\n  \"empty\": \"\"\n}\n"
        );
    }

    #[test]
    fn reports_source_lines_for_nested_fields_and_array_elements() {
        let doc = JsonFormat
            .parse("{\n  \"😀\": [\n    \"one\",\n    \"two\"\n  ],\n  \"end\":\n    \"three\"\n}")
            .unwrap();
        let lines: Vec<_> = doc
            .document
            .entries
            .iter()
            .map(|entry| entry.line_start)
            .collect();
        assert_eq!(lines, [3, 4, 7]);
    }

    #[test]
    fn translates_nested_paths_and_string_arrays_without_key_collisions() {
        let mut doc = JsonFormat.parse(
            r#"{"nav":{"home":"Home","items":["One","Two"],"empty":{}},"nav.home":"Literal","":"Blank","\\e":"Escape"}"#,
        ).unwrap();
        let keys: Vec<_> = doc
            .document
            .entries
            .iter()
            .map(|entry| entry.msgctxt.as_str())
            .collect();
        assert_eq!(
            keys,
            [
                "nav.home",
                "nav.items.0",
                "nav.items.1",
                r"nav\.home",
                r"\e",
                r"\\e"
            ]
        );
        doc.document.entries[0].msgstr = "主页".into();
        doc.document.entries[2].msgstr = "二".into();
        doc.document.entries[3].msgstr = "原样键".into();
        let output = JsonFormat.serialize(&doc).unwrap();
        let result: serde_json::Value = serde_json::from_str(&output).unwrap();
        assert_eq!(result["nav"]["home"], "主页");
        assert_eq!(result["nav"]["items"], serde_json::json!(["One", "二"]));
        assert_eq!(result["nav"]["empty"], serde_json::json!({}));
        assert_eq!(result["nav.home"], "原样键");
        assert_eq!(result[""], "Blank");
        assert_eq!(result["\\e"], "Escape");
        assert!(output.find("\"nav\"").unwrap() < output.find("\"nav.home\"").unwrap());
    }

    #[test]
    fn preserves_opaque_fields_and_round_trips_unicode_and_escapes() {
        let original = r#"{"n":18446744073709551617,"fraction":1.123456789012345678901,"huge":1e999,"yes":true,"none":null,"mix":[1,"Keep",{"z":0,"a":2}],"text":"\u4f60\n\" \\"}"#;
        let mut doc = JsonFormat.parse(original).unwrap();
        assert_eq!(doc.document.entries.len(), 1);
        assert_eq!(doc.document.entries[0].msgid, "你\n\" \\");
        doc.document.entries[0].msgstr = "é𐐀\r\n\" \\ \t".into();
        let output = JsonFormat.serialize(&doc).unwrap();
        for value in [
            "18446744073709551617",
            "1.123456789012345678901",
            "1e999",
            "\"yes\": true",
            "\"none\": null",
            r#"[1,"Keep",{"z":0,"a":2}]"#,
        ] {
            assert!(output.contains(value), "{value} is missing from {output}");
        }
        let reparsed = JsonFormat.parse(&output).unwrap();
        assert_eq!(
            reparsed.document.entries[0].msgid,
            doc.document.entries[0].msgstr
        );
    }

    #[test]
    fn rejects_invalid_json_non_object_roots_and_duplicate_keys() {
        assert!(
            JsonFormat
                .parse("{ invalid")
                .unwrap_err()
                .to_string()
                .contains("JSON 格式无效")
        );
        for input in ["[]", "42", "null", r#""text""#] {
            assert!(
                JsonFormat
                    .parse(input)
                    .unwrap_err()
                    .to_string()
                    .contains("根节点必须是对象")
            );
        }
        assert!(
            JsonFormat
                .parse(r#"{"x":{"y":1,"y":2}}"#)
                .unwrap_err()
                .to_string()
                .contains("重复键")
        );
    }
}
