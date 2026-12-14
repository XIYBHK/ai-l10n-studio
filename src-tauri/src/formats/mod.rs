//! File format routing and the document shared by localization adapters.

pub(crate) mod csv;
pub(crate) mod json;
pub(crate) mod po;

use crate::error::AppError;
use crate::services::po_parser::PODocument;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, path::Path};
use tempfile::NamedTempFile;
#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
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
    ts(export, export_to = crate::ts_export_dir())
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

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(feature = "ts-rs", ts(export, export_to = crate::ts_export_dir()))]
pub struct DiskBase {
    path: String,
    digest: String,
}

impl DiskBase {
    pub(crate) fn new(path: &Path, bytes: &[u8]) -> Self {
        Self {
            path: Self::path_key(path),
            digest: format!("{:x}", Sha256::digest(bytes)),
        }
    }

    fn path_key(path: &Path) -> String {
        dunce::simplified(path).to_string_lossy().into_owned()
    }

    pub(crate) fn capture(path: &Path) -> Result<Self, AppError> {
        match fs::read(path) {
            Ok(bytes) => Ok(Self::new(path, &bytes)),
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(Self {
                path: Self::path_key(path),
                // A real file, even an empty one, always has a SHA-256 digest.
                digest: String::new(),
            }),
            Err(error) => Err(error.into()),
        }
    }
}

pub(crate) fn check_destination(
    path: &Path,
    base: Option<DiskBase>,
    destination: Option<DiskBase>,
) -> Result<DiskBase, String> {
    let key = DiskBase::path_key(path);
    // Opening a save dialog cannot grant permission to overwrite an externally changed source.
    base.filter(|base| base.path == key)
        .or_else(|| destination.filter(|destination| destination.path == key))
        .ok_or_else(|| "DOCUMENT_DISK_CONFLICT".into())
}

pub(crate) fn read_file(path: &Path) -> Result<UnifiedDocument, AppError> {
    let adapter = adapter_for(path)?;
    let content = read_utf8(path, adapter.format_id().label())?;
    let mut doc = adapter.parse(&content)?;
    doc.document.disk_base = Some(DiskBase::new(path, content.as_bytes()));
    Ok(doc)
}

pub(crate) fn write_file(path: &Path, doc: &UnifiedDocument) -> Result<DiskBase, AppError> {
    let adapter = adapter_for(path)?;
    if adapter.format_id() != doc.format {
        return Err(AppError::validation(format!(
            "输出扩展名与 {} 文档格式不一致",
            doc.format.label()
        )));
    }
    write_atomic(
        path,
        &adapter.serialize(doc)?,
        doc.document.disk_base.as_ref(),
    )
}

pub(crate) fn read_utf8(path: &Path, format: &str) -> Result<String, AppError> {
    String::from_utf8(fs::read(path)?)
        .map_err(|error| AppError::parse(format!("{format} 文件必须是 UTF-8 编码: {error}")))
}

pub(crate) fn write_atomic(
    path: &Path,
    content: &str,
    base: Option<&DiskBase>,
) -> Result<DiskBase, AppError> {
    let parent = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let mut temp = NamedTempFile::new_in(parent)?;
    temp.write_all(content.as_bytes())?;
    temp.as_file().sync_all()?;
    let next = DiskBase::new(path, content.as_bytes());
    // Serialize cooperating writers across the final comparison and replacement.
    // Use a bounded set of stable locks outside users' document directories.
    let bucket = Sha256::digest(next.path.as_bytes())[0];
    let lock = std::env::temp_dir()
        .join("ai-l10n-studio-writers")
        .join(format!("{bucket:02x}"));
    let _writer = crate::services::translation_memory::lock_file_writer(&lock)?;
    if let Some(base) = base.filter(|base| base.path == next.path) {
        if base.digest.is_empty() {
            temp.persist_noclobber(path).map_err(|error| {
                if error.error.kind() == std::io::ErrorKind::AlreadyExists {
                    AppError::validation("DOCUMENT_DISK_CONFLICT")
                } else {
                    AppError::Io(error.error)
                }
            })?;
            return Ok(next);
        }
        if DiskBase::capture(path)?.digest != base.digest {
            return Err(AppError::validation("DOCUMENT_DISK_CONFLICT"));
        }
    }
    temp.persist(path)
        .map_err(|error| AppError::Io(error.error))?;
    Ok(next)
}

#[cfg(test)]
#[allow(clippy::unwrap_used)]
mod tests {
    use super::*;
    use crate::commands::workspace::{
        parse_localization_file, parse_po_file, save_localization_file, save_po_file,
        snapshot_localization_save_destination,
    };

    async fn destination(path: &Path) -> Option<DiskBase> {
        Some(
            snapshot_localization_save_destination(path.to_str().unwrap().into())
                .await
                .unwrap(),
        )
    }

    #[test]
    fn competing_saves_from_one_base_only_replace_once() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("shared.po");
        fs::write(&path, "original").unwrap();
        let base = DiskBase::new(&path, b"original");
        let ready = std::sync::Barrier::new(2);
        let save = |text: &'static str| {
            ready.wait();
            write_atomic(&path, text, Some(&base)).map(|_| text)
        };
        let results = std::thread::scope(|scope| {
            let first = scope.spawn(|| save("first"));
            let second = save("second");
            [first.join().unwrap(), second]
        });
        let winner = results.iter().find_map(|r| r.as_ref().ok()).unwrap();
        let conflict = results.iter().find_map(|r| r.as_ref().err()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), *winner);
        assert!(conflict.to_string().contains("DOCUMENT_DISK_CONFLICT"));
    }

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
            save_localization_file(
                output.to_string_lossy().into_owned(),
                doc.clone(),
                destination(&output).await,
            )
            .await
            .is_err()
        );
        assert_eq!(fs::read_to_string(output).unwrap(), "existing");

        let json_output = dir.path().join("output.JSON");
        save_localization_file(
            json_output.to_string_lossy().into_owned(),
            doc,
            destination(&json_output).await,
        )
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
            save_po_file(input_path.into(), PODocument::default(), None)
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
        save_localization_file(
            output.to_str().unwrap().into(),
            doc,
            destination(&output).await,
        )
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
        assert_eq!(
            document.document,
            parser.parse_file(path.canonicalize().unwrap()).unwrap()
        );
        let mut legacy = parse_po_file(file_path.clone()).await.unwrap();
        assert_eq!(document.document, legacy);
        legacy.disk_base = Some(
            save_localization_file(file_path.clone(), document, None)
                .await
                .unwrap(),
        );
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
        save_po_file(file_path, legacy, None).await.unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), expected);
    }

    #[tokio::test]
    async fn checked_save_tracks_exports_and_refuses_external_edits_and_deletion() {
        let dir = tempfile::tempdir().unwrap();
        for (name, text) in [
            ("data.po", "msgid \"A\"\nmsgstr \"B\"\n"),
            ("data.csv", "source,target\nA,B\n"),
            ("data.json", r#"{"A":"B"}"#),
        ] {
            let path = dir.path().join(name);
            let original = path.to_str().unwrap().to_owned();
            fs::write(&path, text).unwrap();
            let mut doc = parse_localization_file(original.clone()).await.unwrap();
            let external = text.replace('B', "C");
            fs::write(&path, &external).unwrap();
            assert!(
                save_localization_file(original.clone(), doc.clone(), destination(&path).await)
                    .await
                    .unwrap_err()
                    .contains("DOCUMENT_DISK_CONFLICT")
            );
            assert_eq!(fs::read_to_string(&path).unwrap(), external);
            fs::remove_file(&path).unwrap();
            assert!(
                save_localization_file(original, doc.clone(), None)
                    .await
                    .is_err()
            );
            assert!(!path.exists());
            let export = dir
                .path()
                .join(format!("copy-{name}"))
                .to_str()
                .unwrap()
                .to_owned();
            assert!(
                save_localization_file(export.clone(), doc.clone(), None)
                    .await
                    .is_err()
            );
            assert!(!Path::new(&export).exists());
            doc.document.disk_base = Some(
                save_localization_file(
                    export.clone(),
                    doc.clone(),
                    destination(Path::new(&export)).await,
                )
                .await
                .unwrap(),
            );
            doc.document.entries[0].msgstr = "new".into();
            doc.document.disk_base = Some(
                save_localization_file(export.clone(), doc.clone(), None)
                    .await
                    .unwrap(),
            );
            fs::write(&export, "changed").unwrap();
            assert!(
                save_localization_file(export.clone(), doc, None)
                    .await
                    .is_err()
            );
            assert_eq!(fs::read_to_string(export).unwrap(), "changed");
        }
    }

    #[tokio::test]
    async fn save_as_protects_a_newly_created_or_changed_destination() {
        let directory = tempfile::tempdir().unwrap();
        let before = "msgid \"Open\"\nmsgstr \"Ouvrir\"\n";
        let source = directory.path().join("source.po");
        fs::write(&source, before).unwrap();
        let doc = parse_po_file(source.to_str().unwrap().into())
            .await
            .unwrap();

        let target = directory.path().join("export.po");
        let output = target.to_str().unwrap().to_owned();
        let was_missing = destination(&target).await;
        fs::write(&target, "new file").unwrap();
        assert!(
            save_po_file(output.clone(), doc.clone(), was_missing)
                .await
                .unwrap_err()
                .contains("DOCUMENT_DISK_CONFLICT")
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "new file");

        let was_existing = destination(&target).await;
        fs::write(&target, "updated file").unwrap();
        assert!(
            save_po_file(output.clone(), doc.clone(), was_existing)
                .await
                .unwrap_err()
                .contains("DOCUMENT_DISK_CONFLICT")
        );
        assert_eq!(fs::read_to_string(&target).unwrap(), "updated file");

        save_po_file(output, doc, destination(&target).await)
            .await
            .unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), before);
        assert_eq!(fs::read_to_string(&source).unwrap(), before);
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
