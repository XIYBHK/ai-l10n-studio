//! PO document DTOs and file helpers for existing callers.

use serde::{Deserialize, Serialize};
use std::{collections::BTreeMap, path::Path};

use crate::error::AppError;
use crate::formats::{DiskBase, po::PoFormat, read_utf8, write_atomic};

#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct PODocument {
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub disk_base: Option<DiskBase>,
    pub header: Option<String>,
    pub metadata: BTreeMap<String, String>,
    pub metadata_is_fuzzy: bool,
    pub entries: Vec<POEntry>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub po_layout: Option<POLayout>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct POLayout {
    pub bom: bool,
    pub crlf: bool,
    /// Decoded header msgstr, including repeated fields in their original order.
    pub header_text: Option<String>,
    pub header_flags: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub header_lines: Option<Vec<String>>,
}

#[derive(Debug, Clone, Default, PartialEq, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct POEntry {
    pub comments: Vec<String>,
    pub translator_comments: String,
    pub msgctxt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub empty_msgctxt: Option<bool>,
    pub msgid: String,
    pub msgstr: String,
    pub line_start: usize,
    pub msgid_plural: Option<String>,
    pub msgstr_plural: Vec<String>,
    pub flags: Vec<String>,
    pub occurrences: Vec<(String, String)>,
    pub obsolete: bool,
    pub previous_msgid: Option<String>,
    pub previous_msgid_plural: Option<String>,
    pub previous_msgctxt: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub obsolete_history: Option<Vec<String>>,
}

#[derive(Debug, Clone, Copy, Default)]
pub struct POParser;

impl POParser {
    pub fn new() -> Result<Self, AppError> {
        Ok(Self)
    }

    pub fn parse_file<P: AsRef<Path>>(&self, path: P) -> Result<PODocument, AppError> {
        let path = path.as_ref();
        let content = read_utf8(path, "PO")?;
        let mut document = PoFormat::parse_document(&content)?;
        document.disk_base = Some(DiskBase::new(path, content.as_bytes()));
        Ok(document)
    }

    pub fn write_file<P: AsRef<Path>>(
        &self,
        path: P,
        document: &PODocument,
    ) -> Result<DiskBase, AppError> {
        write_atomic(
            path.as_ref(),
            &PoFormat::serialize_document(document)?,
            document.disk_base.as_ref(),
        )
    }
}
