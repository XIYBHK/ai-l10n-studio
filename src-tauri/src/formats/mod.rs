//! File format routing and the document shared by localization adapters.

pub(crate) mod json;
pub(crate) mod po;

use crate::error::AppError;
use crate::services::po_parser::PODocument;
use serde::{Deserialize, Serialize};
use std::{fs, io::Write, path::Path};
use tempfile::NamedTempFile;
#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = "../../src/types/generated/")
)]
pub enum LocalizationFormatId {
    Po,
    Json,
}

impl LocalizationFormatId {
    fn label(self) -> &'static str {
        match self {
            Self::Po => "PO",
            Self::Json => "JSON",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = "../../src/types/generated/")
)]
pub struct UnifiedDocument {
    pub format: LocalizationFormatId,
    pub document: PODocument,
    /// Opaque format data. JSON keeps the original text to preserve order and numeric precision.
    pub format_metadata: Option<String>,
}

pub(crate) trait LocalizationFormat: Sync {
    fn format_id(&self) -> LocalizationFormatId;
    fn extensions(&self) -> &'static [&'static str];
    fn parse(&self, content: &str) -> Result<UnifiedDocument, AppError>;
    fn serialize(&self, document: &UnifiedDocument) -> Result<String, AppError>;
}

static FORMATS: &[&dyn LocalizationFormat] = &[&po::PoFormat, &json::JsonFormat];

fn adapter_for(path: &Path) -> Result<&'static dyn LocalizationFormat, AppError> {
    let extension = path.extension().and_then(|value| value.to_str());
    FORMATS
        .iter()
        .copied()
        .find(|format| {
            extension.is_some_and(|extension| {
                format
                    .extensions()
                    .iter()
                    .any(|item| item.eq_ignore_ascii_case(extension))
            })
        })
        .ok_or_else(|| {
            AppError::validation(format!(
                "不支持的本地化文件扩展名: {}",
                extension
                    .map(|ext| format!(".{ext}"))
                    .unwrap_or_else(|| "无扩展名".into())
            ))
        })
}

pub(crate) fn read_file(path: &Path) -> Result<UnifiedDocument, AppError> {
    let adapter = adapter_for(path)?;
    adapter.parse(&read_utf8(path, adapter.format_id().label())?)
}

pub(crate) fn write_file(path: &Path, doc: &UnifiedDocument) -> Result<(), AppError> {
    let adapter = adapter_for(path)?;
    if adapter.format_id() != doc.format {
        return Err(AppError::validation(format!(
            "输出扩展名与 {} 文档格式不一致",
            doc.format.label()
        )));
    }
    write_atomic(path, &adapter.serialize(doc)?)
}

pub(crate) fn read_utf8(path: &Path, format: &str) -> Result<String, AppError> {
    String::from_utf8(fs::read(path)?)
        .map_err(|error| AppError::parse(format!("{format} 文件必须是 UTF-8 编码: {error}")))
}

pub(crate) fn write_atomic(path: &Path, content: &str) -> Result<(), AppError> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut temp = NamedTempFile::new_in(parent)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    temp.persist(path)
        .map_err(|error| AppError::Io(error.error))?;
    Ok(())
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;

    #[test]
    fn routes_supported_extensions_case_insensitively() {
        for (path, expected) in [
            ("messages.PO", LocalizationFormatId::Po),
            ("messages.Pot", LocalizationFormatId::Po),
            ("messages.JsOn", LocalizationFormatId::Json),
        ] {
            assert_eq!(adapter_for(Path::new(path)).unwrap().format_id(), expected);
        }
        for path in ["messages", "messages.txt", "messages.yaml"] {
            let error = adapter_for(Path::new(path)).err().unwrap();
            assert!(error.to_string().contains("不支持的本地化文件扩展名"));
        }
    }

    #[test]
    fn rejects_mismatched_export_without_replacing_the_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("messages.JSON");
        let output = dir.path().join("output.po");
        fs::write(&input, r#"{"open":"Open"}"#).unwrap();
        fs::write(&output, "existing").unwrap();
        let doc = read_file(&input).unwrap();
        assert!(write_file(&output, &doc).is_err());
        assert_eq!(fs::read_to_string(output).unwrap(), "existing");

        let json_output = dir.path().join("output.JSON");
        write_file(&json_output, &doc).unwrap();
        assert_eq!(
            fs::read_to_string(json_output).unwrap(),
            "{\n  \"open\": \"Open\"\n}\n"
        );
    }

    #[test]
    fn preserves_legacy_po_serialization_for_rich_documents() {
        let input = r#"# Catalog
msgid ""
msgstr ""
"Language: fr\n"
"Plural-Forms: nplurals=2; plural=n>1;\n"

# Translator note
#. Extracted note
#: src/main.rs:2
#, fuzzy, c-format
#| msgid "old"
msgctxt "menu"
msgid "File %d"
"\n"
msgid_plural "Files %d"
msgstr[0] "Fichier %d\n"
msgstr[1] "Fichiers %d"

#~ msgid "Unused"
#~ msgstr "Ancien"
"#;
        let expected = r#"# Catalog
msgid ""
msgstr "Language: fr\nPlural-Forms: nplurals=2; plural=n>1;\n"

# Translator note
#. Extracted note
#: src/main.rs:2
#, fuzzy, c-format
#| msgid "old"
msgctxt "menu"
msgid "File %d\n"
msgid_plural "Files %d"
msgstr[0] "Fichier %d\n"
msgstr[1] "Fichiers %d"

#~ msgid "Unused"
#~ msgstr "Ancien"
"#;
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("strings.po");
        fs::write(&path, input).unwrap();

        let document = read_file(&path).unwrap();
        let parser = crate::services::po_parser::POParser::new().unwrap();
        assert_eq!(document.document, parser.parse_file(&path).unwrap());
        write_file(&path, &document).unwrap();
        assert_eq!(fs::read_to_string(path).unwrap(), expected);
    }
}
