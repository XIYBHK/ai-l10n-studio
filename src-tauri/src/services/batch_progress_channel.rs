//! Reliable batch results and progress share one generated IPC contract.
use crate::services::translation_stats::TranslationStats;
use serde::{Deserialize, Serialize};
#[cfg(feature = "ts-rs")]
use ts_rs::TS;

#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct TranslationInput {
    pub text: String,
    pub context: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub enum TranslationSource {
    Tm,
    Dedup,
    Ai,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct TranslationItem {
    pub index: usize,
    pub translation: String,
    pub source: TranslationSource,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct BatchProgressEvent {
    #[cfg_attr(feature = "ts-rs", ts(type = "number"))]
    pub task_id: u64,
    pub processed: usize,
    pub total: usize,
    pub items: Vec<TranslationItem>,
    // Cumulative snapshot for this task, never per-item estimates.
    pub stats: TranslationStats,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(feature = "ts-rs", ts(export, export_to = crate::ts_export_dir()))]
pub struct BatchFailure {
    pub reason: String,
    // Half-open range of original slots in the interrupted batch.
    pub batch_start: usize,
    pub batch_end: usize,
    // Original slot offsets, not IDs from the model's deduplicated request.
    pub failed_indices: Vec<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct BatchResultWithTaskId {
    #[cfg_attr(feature = "ts-rs", ts(type = "number"))]
    pub task_id: u64,
    pub items: Vec<TranslationItem>,
    pub cancelled: bool,
    pub stats: TranslationStats,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    #[cfg_attr(feature = "ts-rs", ts(optional))]
    pub failure: Option<BatchFailure>,
}
