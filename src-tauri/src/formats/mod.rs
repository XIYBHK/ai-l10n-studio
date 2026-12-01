//! File format routing and the document shared by localization adapters.

pub(crate) mod csv;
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
    Csv,
}

impl LocalizationFormatId {
    fn label(self) -> &'static str {
        match self {
            Self::Po => "PO",
            Self::Json => "JSON",
            Self::Csv => "CSV",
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
    /// Opaque adapter data used to preserve the original file structure on export.
    pub format_metadata: Option<String>,
}

pub(crate) trait LocalizationFormat: Sync {
    fn format_id(&self) -> LocalizationFormatId;
    fn extensions(&self) -> &'static [&'static str];
    fn parse(&self, content: &str) -> Result<UnifiedDocument, AppError>;
    fn serialize(&self, document: &UnifiedDocument) -> Result<String, AppError>;
}

static FORMATS: &[&dyn LocalizationFormat] = &[&po::PoFormat, &json::JsonFormat, &csv::CsvFormat];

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
    use crate::commands::workspace::{
        parse_localization_file, parse_po_file, save_localization_file, save_po_file,
    };

    #[test]
    fn routes_supported_extensions_case_insensitively() {
        for (path, expected) in [
            ("messages.PO", LocalizationFormatId::Po),
            ("messages.Pot", LocalizationFormatId::Po),
            ("messages.JsOn", LocalizationFormatId::Json),
            ("messages.CsV", LocalizationFormatId::Csv),
        ] {
            assert_eq!(adapter_for(Path::new(path)).unwrap().format_id(), expected);
        }
        for path in ["messages", "messages.txt", "messages.yaml"] {
            let error = adapter_for(Path::new(path)).err().unwrap();
            assert!(error.to_string().contains("不支持的本地化文件扩展名"));
        }
    }

    #[tokio::test]
    async fn rejects_mismatched_export_without_replacing_the_existing_file() {
        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("messages.JSON");
        let output = dir.path().join("output.po");
        fs::write(&input, r#"{"open":"Open"}"#).unwrap();
        fs::write(&output, "existing").unwrap();
        let doc = parse_localization_file(input.to_string_lossy().into_owned())
            .await
            .unwrap();
        assert!(
            save_localization_file(output.to_string_lossy().into_owned(), doc.clone())
                .await
                .is_err()
        );
        assert_eq!(fs::read_to_string(output).unwrap(), "existing");

        let json_output = dir.path().join("output.JSON");
        save_localization_file(json_output.to_string_lossy().into_owned(), doc)
            .await
            .unwrap();
        assert_eq!(
            fs::read_to_string(json_output).unwrap(),
            "{\n  \"open\": \"Open\"\n}\n"
        );
    }

    #[tokio::test]
    async fn csv_uses_the_generic_document_commands_and_keeps_legacy_po_paths() {
        use crate::commands::file_format::{detect_file_format, get_file_metadata};
        use crate::services::file_format::FileFormat;

        let dir = tempfile::tempdir().unwrap();
        let input = dir.path().join("input.CSV");
        let output = dir.path().join("output.csv");
        let original = "key,source,speaker\r\nmenu,Open,Ada\r\n";
        fs::write(&input, original).unwrap();
        let input_path = input.to_str().unwrap();
        assert!(
            parse_po_file(input_path.into())
                .await
                .unwrap_err()
                .contains("不支持的文件类型")
        );
        assert!(
            save_po_file(input_path.into(), PODocument::default())
                .await
                .is_err()
        );

        assert_eq!(
            detect_file_format(input_path.into()).await.unwrap(),
            FileFormat::CSV
        );
        assert_eq!(
            get_file_metadata(input_path.into())
                .await
                .unwrap()
                .total_entries,
            1
        );
        let restricted_dir = dir.path().join(".git");
        fs::create_dir(&restricted_dir).unwrap();
        let restricted = restricted_dir.join("contents.csv");
        fs::write(&restricted, original).unwrap();
        let restricted_path = restricted.to_str().unwrap();
        assert!(
            detect_file_format(restricted_path.into())
                .await
                .unwrap_err()
                .to_string()
                .contains("敏感目录")
        );
        assert!(
            get_file_metadata(restricted_path.into())
                .await
                .unwrap_err()
                .to_string()
                .contains("敏感目录")
        );
        let mut doc = parse_localization_file(input_path.into()).await.unwrap();
        doc.document.entries[0].msgstr = "打开".into();
        save_localization_file(output.to_str().unwrap().into(), doc)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(input).unwrap(), original);
        assert_eq!(
            fs::read_to_string(output).unwrap(),
            "key,source,speaker,target\r\nmenu,Open,Ada,打开\r\n"
        );
    }

    #[tokio::test]
    async fn preserves_legacy_po_serialization_for_rich_documents() {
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

        let file_path = path.to_str().unwrap().to_owned();
        let document = parse_localization_file(file_path.clone()).await.unwrap();
        let parser = crate::services::po_parser::POParser::new().unwrap();
        assert_eq!(document.document, parser.parse_file(&path).unwrap());
        let legacy = parse_po_file(file_path.clone()).await.unwrap();
        assert_eq!(document.document, legacy);
        save_localization_file(file_path.clone(), document)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        save_po_file(file_path, legacy).await.unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }

    #[test]
    fn large_po_open_leaves_command_dispatch_available() {
        use std::fmt::Write as _;
        use tokio::sync::oneshot;

        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("large.po");
        let mut po = String::new();
        for i in 0..50_000 {
            writeln!(
                po,
                "msgctxt \"menu\"\nmsgid \"Message {i}\"\nmsgstr \"Translation {i}\"\n"
            )
            .unwrap();
        }
        fs::write(&path, po).unwrap();

        let runtime = tokio::runtime::Builder::new_current_thread()
            .max_blocking_threads(1)
            .build()
            .unwrap();
        runtime.block_on(async {
            // Hold the sole file worker so the open stays pending regardless of CPU or disk speed.
            let (entered, started) = oneshot::channel();
            let (release, held) = oneshot::channel::<()>();
            let worker = tokio::task::spawn_blocking(move || {
                entered.send(()).unwrap();
                let _ = held.blocking_recv();
            });
            started.await.unwrap();
            let open = parse_po_file(path.to_string_lossy().into_owned());
            tokio::pin!(open);
            let query_finished_first = tokio::select! {
                biased;
                _ = &mut open => false,
                langs = async { crate::commands::language::get_supported_langs() } => !langs.unwrap().is_empty(),
            };
            release.send(()).unwrap();
            worker.await.unwrap();
            assert!(query_finished_first);
            let doc = open.await.unwrap();
            assert_eq!(doc.entries.len(), 50_000);
            assert_eq!(doc.entries[49_999].msgstr, "Translation 49999");
        });
    }
}
