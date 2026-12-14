use super::batch_progress_channel::TranslationInput;
use super::structural_validator::validate_input_structure;
use crate::error::AppError;
use chrono::{DateTime, Utc};
use indexmap::IndexMap;
use parking_lot::RwLock;
use serde::{Deserialize, Serialize};
use std::fs;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::Arc;

mod ue_locations;
pub(super) use ue_locations::UeLocationIndex;

// All in-process library readers and writers share this short-lived disk transaction lock.
// It is never held while awaiting an AI request.
pub(crate) static LIBRARY_FILE_LOCK: RwLock<LibraryState> = RwLock::new(LibraryState {
    snapshot: None,
    manager_base: None,
});

pub(crate) fn atomic_write_library<T: Serialize>(path: &Path, value: &T) -> Result<(), AppError> {
    write_library(path, value, || Ok(())).map(drop)
}

fn write_library<T: Serialize>(
    path: &Path,
    value: &T,
    before_replace: impl FnOnce() -> Result<(), AppError>,
) -> Result<String, AppError> {
    let parent = path
        .parent()
        .filter(|path| !path.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    fs::create_dir_all(parent)?;
    let mut temporary = tempfile::NamedTempFile::new_in(parent)?;
    let contents = serde_json::to_string_pretty(value)?;
    temporary.write_all(contents.as_bytes())?;
    temporary.as_file().sync_all()?;
    before_replace()?;
    temporary
        .persist(path)
        .map_err(|error| AppError::Io(error.error))?;
    Ok(contents)
}

#[cfg(feature = "ts-rs")]
use ts_rs::TS;

/// Canonicalize aliases without conflating simplified and traditional Chinese.
pub fn canonical_target_language(language: &str) -> String {
    let language = language.trim().replace('_', "-");
    match language.to_ascii_lowercase().as_str() {
        "zh-cn" | "zh-sg" | "zh-hans" => "zh-Hans".into(),
        "zh-tw" | "zh-hk" | "zh-mo" | "zh-hant" => "zh-Hant".into(),
        _ => language.to_ascii_lowercase(),
    }
}

/// JSON tuples prevent collisions with source text containing pipes or quotes.
pub fn memory_key(source: &str, context: Option<&str>, target: &str) -> String {
    serde_json::json!([source, context, canonical_target_language(target)]).to_string()
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct TranslationMemory {
    pub revision: u32,
    #[cfg_attr(feature = "ts-rs", ts(type = "Record<string, string>"))]
    pub memory: IndexMap<String, String>,
    pub stats: MemoryStats,
    #[cfg_attr(feature = "ts-rs", ts(type = "string"))]
    pub last_updated: DateTime<Utc>,
}

/// Only the manager IPC carries the base of the draft. Disk and exports use TranslationMemory.
#[derive(Debug, Serialize, Deserialize, Clone)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct TranslationMemorySnapshot {
    #[serde(flatten)]
    pub data: TranslationMemory,
    pub content_base: String,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct ConfirmedTranslation {
    pub source: String,
    pub translation: String,
    pub context: Option<String>,
    pub language: String,
}

#[derive(Debug, Serialize, Deserialize, Clone, Default)]
#[cfg_attr(feature = "ts-rs", derive(TS))]
#[cfg_attr(
    feature = "ts-rs",
    ts(export, export_to = crate::ts_export_dir())
)]
pub struct MemoryStats {
    pub total_entries: usize,
    pub hits: usize,
    pub misses: usize,
}

#[derive(Clone, PartialEq, Eq)]
struct DiskImage {
    path: PathBuf,
    contents: Option<Arc<String>>,
}

impl DiskImage {
    fn matches(&self, path: &Path, contents: Option<&str>) -> bool {
        self.path == path && self.contents.as_deref().map(String::as_str) == contents
    }
}

struct ValidatedMemory {
    file: DiskImage,
    data: TranslationMemory,
}

struct ManagerBase {
    file: DiskImage,
    token: String,
}

fn read_memory_file(path: &Path) -> Result<Option<String>, AppError> {
    match fs::read_to_string(path) {
        Ok(contents) => Ok(Some(contents)),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(error) => Err(error.into()),
    }
}

fn revision_conflict() -> AppError {
    AppError::validation("翻译记忆已被其他操作修改，请重新加载后再保存")
}

// Lock a stable sibling: replacing the JSON file must not replace the object writers lock.
pub(crate) fn lock_file_writer(path: &Path) -> Result<fs::File, AppError> {
    if let Some(parent) = path
        .parent()
        .filter(|parent| !parent.as_os_str().is_empty())
    {
        fs::create_dir_all(parent)?;
    }
    let mut sibling = path.as_os_str().to_owned();
    sibling.push(".lock");
    let file = fs::File::options()
        .read(true)
        .write(true)
        .create(true)
        .truncate(false)
        .open(sibling)?;
    file.lock()?;
    Ok(file)
}

impl ValidatedMemory {
    fn from_disk(path: &Path, contents: Option<String>) -> Result<Self, AppError> {
        let data = match &contents {
            Some(json) => {
                let mut memory: TranslationMemory = serde_json::from_str(json)?;
                memory.validate_entries(None)?;
                memory.stats.total_entries = memory.memory.len();
                memory
            }
            None => TranslationMemory::new(),
        };
        Ok(Self {
            file: DiskImage {
                path: path.into(),
                contents: contents.map(Arc::new),
            },
            data,
        })
    }
}

// Keep at most one validated library. The exact JSON also detects external edits that
// preserve revision, file size and modification time.
#[derive(Default)]
pub(crate) struct LibraryState {
    snapshot: Option<ValidatedMemory>,
    // Reuse the token only while the complete bytes of the issued image match.
    manager_base: Option<ManagerBase>,
}

impl LibraryState {
    fn take_current(
        &mut self,
        path: &Path,
        contents: Option<String>,
    ) -> Result<ValidatedMemory, AppError> {
        match self.snapshot.take() {
            Some(cached) if cached.file.matches(path, contents.as_deref()) => Ok(cached),
            _ => ValidatedMemory::from_disk(path, contents),
        }
    }

    fn read_latest(&mut self, path: &Path) -> Result<&ValidatedMemory, AppError> {
        let latest = self.take_current(path, read_memory_file(path)?)?;
        Ok(self.snapshot.insert(latest))
    }

    fn issue_snapshot(
        &mut self,
        data: TranslationMemory,
        file: DiskImage,
    ) -> TranslationMemorySnapshot {
        let base = match &mut self.manager_base {
            Some(base) if base.file == file => base,
            slot => slot.insert(ManagerBase {
                file,
                token: uuid::Uuid::new_v4().to_string(),
            }),
        };
        TranslationMemorySnapshot {
            data,
            content_base: base.token.clone(),
        }
    }

    fn read_manager(&mut self, path: &Path) -> Result<TranslationMemorySnapshot, AppError> {
        let latest = self.read_latest(path)?;
        let (data, file) = (latest.data.clone(), latest.file.clone());
        Ok(self.issue_snapshot(data, file))
    }

    fn read_shared(lock: &RwLock<Self>, path: &Path) -> Result<TranslationMemory, AppError> {
        {
            let state = lock.read();
            if let Some(cached) = state
                .snapshot
                .as_ref()
                .filter(|cached| cached.file.path == path)
            {
                let Some(contents) = read_memory_file(path)? else {
                    return Ok(TranslationMemory::new());
                };
                if cached.file.matches(path, Some(&contents)) {
                    return Ok(cached.data.clone());
                }
            }
        }
        // Re-read under the write lock: another transaction may have finished after the miss.
        Ok(lock.write().read_latest(path)?.data.clone())
    }

    fn commit<R>(
        &mut self,
        path: &Path,
        expected: Option<(u32, &str)>,
        mutate: impl FnOnce(&mut TranslationMemory) -> Result<R, AppError>,
    ) -> Result<(&ValidatedMemory, R), AppError> {
        let _writer = lock_file_writer(path)?;
        // The draft is private until replacement succeeds, including on cache hits.
        let mut snapshot = self.take_current(path, read_memory_file(path)?)?;
        if expected.is_some_and(|(revision, token)| {
            revision != snapshot.data.revision
                || self
                    .manager_base
                    .as_ref()
                    .is_none_or(|issued| issued.token != token || issued.file != snapshot.file)
        }) {
            self.snapshot = Some(snapshot);
            return Err(revision_conflict());
        }
        let revision = snapshot
            .data
            .revision
            .checked_add(1)
            .ok_or_else(|| AppError::validation("翻译记忆版本号已达上限"))?;
        let result = mutate(&mut snapshot.data)?;
        snapshot.data.revision = revision;
        snapshot.data.stats.total_entries = snapshot.data.memory.len();
        snapshot.data.last_updated = Utc::now();
        let written = write_library(path, &snapshot.data, || {
            let current = read_memory_file(path)?;
            if !snapshot.file.matches(path, current.as_deref()) {
                self.snapshot = Some(ValidatedMemory::from_disk(path, current)?);
                return Err(revision_conflict());
            }
            Ok(())
        })?;
        snapshot.file.contents = Some(Arc::new(written));
        Ok((self.snapshot.insert(snapshot), result))
    }

    fn replace(
        &mut self,
        path: &Path,
        draft: TranslationMemorySnapshot,
    ) -> Result<TranslationMemorySnapshot, AppError> {
        let (latest, ()) = self.commit(
            path,
            Some((draft.data.revision, &draft.content_base)),
            |data| {
                draft.data.validate_entries(Some(data))?;
                *data = draft.data;
                Ok(())
            },
        )?;
        let (data, file) = (latest.data.clone(), latest.file.clone());
        Ok(self.issue_snapshot(data, file))
    }

    fn confirm(
        &mut self,
        path: &Path,
        updates: IndexMap<String, String>,
    ) -> Result<usize, AppError> {
        let count = updates.len();
        self.commit(path, None, |memory| {
            memory.memory.extend(updates);
            Ok(())
        })?;
        Ok(count)
    }
}

#[cfg(test)]
thread_local! {
    static FULL_VALIDATIONS: std::cell::Cell<usize> = const { std::cell::Cell::new(0) };
}

impl TranslationMemory {
    pub fn new() -> Self {
        let memory = get_builtin_memory();
        let total_entries = memory.len();
        Self {
            revision: 0,
            memory,
            stats: MemoryStats {
                total_entries,
                ..MemoryStats::default()
            },
            last_updated: Utc::now(),
        }
    }

    pub fn new_from_file<P: AsRef<Path>>(file_path: P) -> Result<Self, AppError> {
        LibraryState::read_shared(&LIBRARY_FILE_LOCK, file_path.as_ref())
    }

    pub fn transaction<R>(
        path: impl AsRef<Path>,
        mutate: impl FnOnce(&mut Self) -> Result<R, AppError>,
    ) -> Result<(Self, R), AppError> {
        let mut state = LIBRARY_FILE_LOCK.write();
        let (memory, result) = state.commit(path.as_ref(), None, |memory| {
            let result = mutate(memory)?;
            memory.validate_entries(None)?;
            Ok(result)
        })?;
        Ok((memory.data.clone(), result))
    }

    #[cfg(test)]
    pub fn save_to_file(&self, path: impl AsRef<Path>) -> Result<Self, AppError> {
        let path = path.as_ref();
        let mut state = LIBRARY_FILE_LOCK.write();
        let mut draft = state.read_manager(path)?;
        draft.data = self.clone();
        Ok(state.replace(path, draft)?.data)
    }

    pub fn confirm(
        path: impl AsRef<Path>,
        pairs: Vec<ConfirmedTranslation>,
    ) -> Result<usize, AppError> {
        if pairs.is_empty() {
            return Ok(0);
        }
        let mut unique = IndexMap::new();
        let mut rejected = Vec::new();
        for (index, pair) in pairs.into_iter().enumerate() {
            if pair.source.trim().is_empty()
                || pair.translation.trim().is_empty()
                || pair.language.trim().is_empty()
            {
                rejected.push(format!(
                    "第 {} 项：确认译文必须包含原文、译文和目标语言",
                    index + 1
                ));
                continue;
            }
            if let Err(error) =
                validate_input_structure(&pair.source, pair.context.as_deref(), &pair.translation)
            {
                rejected.push(format!("第 {} 项「{}」：{error}", index + 1, pair.source));
                continue;
            }
            let key = memory_key(&pair.source, pair.context.as_deref(), &pair.language);
            if let Some(previous) = unique.insert(key, pair.translation.clone()) {
                if previous != pair.translation {
                    rejected.push(format!(
                        "第 {} 项「{}」：同一记忆键存在不同的确认译文",
                        index + 1,
                        pair.source
                    ));
                }
            }
        }
        if !rejected.is_empty() {
            return Err(AppError::validation(format!(
                "本次确认未写入翻译记忆库。{}",
                rejected.join("\n")
            )));
        }
        LIBRARY_FILE_LOCK.write().confirm(path.as_ref(), unique)
    }

    // Disk reads must allow a manager to open and repair legacy translations. A
    // replacement additionally checks the structure of each new or changed value.
    fn validate_entries(&self, replaced: Option<&Self>) -> Result<(), AppError> {
        #[cfg(test)]
        FULL_VALIDATIONS.set(FULL_VALIDATIONS.get() + 1);
        for (key, translation) in &self.memory {
            let (source, context, target): (String, Option<String>, String) =
                serde_json::from_str(key).map_err(|_| {
                    AppError::validation("翻译记忆键必须为 [原文, 上下文, 目标语言]")
                })?;
            if source.trim().is_empty()
                || translation.trim().is_empty()
                || target.is_empty()
                || *key != memory_key(&source, context.as_deref(), &target)
            {
                return Err(AppError::validation("翻译记忆目标语言或键格式无效"));
            }
            if replaced.is_some_and(|previous| previous.memory.get(key) != Some(translation)) {
                validate_input_structure(&source, context.as_deref(), translation).map_err(
                    |error| AppError::validation(format!("记忆条目「{source}」：{error}")),
                )?;
            }
        }
        Ok(())
    }

    pub fn get_translation(
        &mut self,
        source: &str,
        context: Option<&str>,
        target: &str,
    ) -> Option<String> {
        let translation = if target.trim().is_empty() {
            None
        } else {
            self.memory
                .get(&memory_key(source, context, target))
                .filter(|translation| {
                    validate_input_structure(source, context, translation).is_ok()
                })
                .cloned()
        };
        self.record_lookup(translation)
    }

    pub(super) fn lookup_for_translation(
        &mut self,
        input: &TranslationInput,
        target: &str,
        ue_locations: &mut Option<UeLocationIndex>,
        allow_exact: bool,
        accepts_incremental: impl FnOnce(&str) -> bool,
    ) -> Option<String> {
        let source = input.text.as_str();
        let context = input.context.as_deref();
        let target = canonical_target_language(target);
        let exact = self.memory.get(&memory_key(source, context, &target));
        let translation = if let Some(exact) = exact {
            // An existing key still takes priority, including when an exact result
            // is bypassed for current term rules or fails a structure check.
            allow_exact.then_some(exact.as_str())
        } else {
            UeLocationIndex::lookup(ue_locations, &self.memory, source, context, &target)
                .filter(|candidate| !candidate.trim().is_empty() && accepts_incremental(candidate))
        }
        .filter(|translation| validate_input_structure(source, context, translation).is_ok())
        .map(str::to_owned);
        self.record_lookup(translation)
    }

    fn record_lookup(&mut self, translation: Option<String>) -> Option<String> {
        if translation.is_some() {
            self.stats.hits += 1;
        } else {
            self.stats.misses += 1;
        }
        translation
    }

    pub fn add_translation(
        &mut self,
        source: String,
        target: String,
        context: Option<&str>,
        target_lang: &str,
    ) {
        if target_lang.trim().is_empty() {
            return;
        }
        let key = memory_key(&source, context, target_lang);
        if self.memory.len() >= 10000 && !self.memory.contains_key(&key) {
            self.memory.shift_remove_index(0);
        }
        self.memory.insert(key, target);
        self.stats.total_entries = self.memory.len();
        self.last_updated = Utc::now();
    }

    pub fn get_hit_rate(&self) -> f64 {
        let total = self.stats.hits + self.stats.misses;
        if total == 0 {
            0.0
        } else {
            self.stats.hits as f64 / total as f64
        }
    }

    pub fn clear(&mut self) {
        self.memory.clear();
        self.stats = MemoryStats::default();
        self.last_updated = Utc::now();
    }

    pub fn get_stats(&self) -> &MemoryStats {
        &self.stats
    }
    pub fn get_size(&self) -> usize {
        self.memory.len()
    }
}

impl TranslationMemorySnapshot {
    pub fn load(path: impl AsRef<Path>) -> Result<Self, AppError> {
        LIBRARY_FILE_LOCK.write().read_manager(path.as_ref())
    }

    pub fn save(self, path: impl AsRef<Path>) -> Result<Self, AppError> {
        LIBRARY_FILE_LOCK.write().replace(path.as_ref(), self)
    }
}

#[cfg(test)]
#[path = "tests/library_consistency_tests.rs"]
mod library_consistency_tests;

impl Default for TranslationMemory {
    fn default() -> Self {
        Self::new()
    }
}

pub fn get_builtin_memory() -> IndexMap<String, String> {
    let mut memory = IndexMap::new();

    // XTools 命名空间
    memory.insert(
        memory_key("XTools|Random", None, "zh-Hans"),
        "XTools|随机".to_string(),
    );
    memory.insert(
        memory_key("XTools|Sort", None, "zh-Hans"),
        "XTools|排序".to_string(),
    );
    memory.insert(
        memory_key("XTools|Array", None, "zh-Hans"),
        "XTools|数组".to_string(),
    );
    memory.insert(
        memory_key("XTools|Collision", None, "zh-Hans"),
        "XTools|碰撞".to_string(),
    );
    memory.insert(
        memory_key("XTools|Math", None, "zh-Hans"),
        "XTools|数学".to_string(),
    );
    memory.insert(
        memory_key("XTools|String", None, "zh-Hans"),
        "XTools|字符串".to_string(),
    );
    memory.insert(
        memory_key("XTools|Transform", None, "zh-Hans"),
        "XTools|Transform".to_string(),
    );
    memory.insert(
        memory_key("XTools|Utilities", None, "zh-Hans"),
        "XTools|工具".to_string(),
    );
    memory.insert(
        memory_key("XTools|Debug", None, "zh-Hans"),
        "XTools|调试".to_string(),
    );

    // Asset Naming 相关
    memory.insert(
        memory_key("Asset Naming", None, "zh-Hans"),
        "资产命名".to_string(),
    );
    memory.insert(
        memory_key("Asset Naming|Validation", None, "zh-Hans"),
        "资产命名|验证".to_string(),
    );
    memory.insert(
        memory_key("Asset Naming|Exclusion Rules", None, "zh-Hans"),
        "资产命名|排除规则".to_string(),
    );
    memory.insert(
        memory_key("Asset Naming|Prefix", None, "zh-Hans"),
        "资产命名|前缀".to_string(),
    );
    memory.insert(
        memory_key("Asset Naming|Suffix", None, "zh-Hans"),
        "资产命名|后缀".to_string(),
    );

    // 常见术语
    memory.insert(
        memory_key("Connection", None, "zh-Hans"),
        "连接".to_string(),
    );
    memory.insert(
        memory_key("Connection Mode", None, "zh-Hans"),
        "连接模式".to_string(),
    );
    memory.insert(memory_key("Ascending", None, "zh-Hans"), "升序".to_string());
    memory.insert(
        memory_key("Descending", None, "zh-Hans"),
        "降序".to_string(),
    );
    memory.insert(
        memory_key("Input Array", None, "zh-Hans"),
        "输入数组".to_string(),
    );
    memory.insert(
        memory_key("Output Array", None, "zh-Hans"),
        "输出数组".to_string(),
    );
    memory.insert(
        memory_key("Return Value", None, "zh-Hans"),
        "返回值".to_string(),
    );
    memory.insert(
        memory_key("Start Index", None, "zh-Hans"),
        "起始索引".to_string(),
    );
    memory.insert(
        memory_key("End Index", None, "zh-Hans"),
        "结束索引".to_string(),
    );
    memory.insert(
        memory_key("Max Distance", None, "zh-Hans"),
        "最大距离".to_string(),
    );
    memory.insert(
        memory_key("Min Distance", None, "zh-Hans"),
        "最小距离".to_string(),
    );
    memory.insert(
        memory_key("Random Stream", None, "zh-Hans"),
        "随机流送".to_string(),
    );
    memory.insert(
        memory_key("Reference Location", None, "zh-Hans"),
        "参考位置".to_string(),
    );
    memory.insert(
        memory_key("Sorted Actors", None, "zh-Hans"),
        "排序后的Actors".to_string(),
    );
    memory.insert(
        memory_key("Original Indices", None, "zh-Hans"),
        "原始索引".to_string(),
    );
    memory.insert(
        memory_key("Static Mesh", None, "zh-Hans"),
        "静态网格体".to_string(),
    );
    memory.insert(
        memory_key("Skeletal Mesh", None, "zh-Hans"),
        "骨骼网格体".to_string(),
    );
    memory.insert(
        memory_key("Is Valid", None, "zh-Hans"),
        "是否有效".to_string(),
    );
    memory.insert(memory_key("In Place", None, "zh-Hans"), "原地".to_string());
    memory.insert(memory_key("By Value", None, "zh-Hans"), "按值".to_string());
    memory.insert(
        memory_key("By Reference", None, "zh-Hans"),
        "按引用".to_string(),
    );

    // 常见短语
    memory.insert(memory_key("Unique", None, "zh-Hans"), "去重".to_string());
    memory.insert(memory_key("Slice", None, "zh-Hans"), "截取".to_string());
    memory.insert(
        memory_key("Primitives", None, "zh-Hans"),
        "基础类型".to_string(),
    );
    memory.insert(
        memory_key("Constant Speed", None, "zh-Hans"),
        "匀速".to_string(),
    );
    memory.insert(memory_key("Stream", None, "zh-Hans"), "流送".to_string());
    memory.insert(memory_key("Asset", None, "zh-Hans"), "资产".to_string());
    memory.insert(memory_key("Index", None, "zh-Hans"), "索引".to_string());
    memory.insert(memory_key("Indices", None, "zh-Hans"), "索引".to_string());
    memory.insert(memory_key("Value", None, "zh-Hans"), "值".to_string());
    memory.insert(memory_key("Weight", None, "zh-Hans"), "权重".to_string());
    memory.insert(
        memory_key("Probability", None, "zh-Hans"),
        "概率".to_string(),
    );
    memory.insert(memory_key("Distance", None, "zh-Hans"), "距离".to_string());
    memory.insert(memory_key("Speed", None, "zh-Hans"), "速度".to_string());
    memory.insert(memory_key("Direction", None, "zh-Hans"), "方向".to_string());
    memory.insert(memory_key("Location", None, "zh-Hans"), "位置".to_string());
    memory.insert(memory_key("Rotation", None, "zh-Hans"), "旋转".to_string());
    memory.insert(memory_key("Scale", None, "zh-Hans"), "缩放".to_string());
    memory.insert(memory_key("True", None, "zh-Hans"), "True".to_string());
    memory.insert(memory_key("False", None, "zh-Hans"), "False".to_string());
    memory.insert(memory_key("None", None, "zh-Hans"), "无".to_string());
    memory.insert(memory_key("Default", None, "zh-Hans"), "默认".to_string());
    memory.insert(memory_key("Custom", None, "zh-Hans"), "自定义".to_string());

    // UE 常用术语
    memory.insert(memory_key("Settings", None, "zh-Hans"), "设置".to_string());
    memory.insert(memory_key("Options", None, "zh-Hans"), "选项".to_string());
    memory.insert(memory_key("File", None, "zh-Hans"), "文件".to_string());
    memory.insert(memory_key("Edit", None, "zh-Hans"), "编辑".to_string());
    memory.insert(memory_key("View", None, "zh-Hans"), "视图".to_string());
    memory.insert(memory_key("Help", None, "zh-Hans"), "帮助".to_string());
    memory.insert(memory_key("Save", None, "zh-Hans"), "保存".to_string());
    memory.insert(memory_key("Load", None, "zh-Hans"), "加载".to_string());
    memory.insert(memory_key("New", None, "zh-Hans"), "新建".to_string());
    memory.insert(memory_key("Open", None, "zh-Hans"), "打开".to_string());
    memory.insert(memory_key("Close", None, "zh-Hans"), "关闭".to_string());
    memory.insert(memory_key("Exit", None, "zh-Hans"), "退出".to_string());
    memory.insert(memory_key("Cancel", None, "zh-Hans"), "取消".to_string());
    memory.insert(memory_key("OK", None, "zh-Hans"), "确定".to_string());
    memory.insert(memory_key("Yes", None, "zh-Hans"), "是".to_string());
    memory.insert(memory_key("No", None, "zh-Hans"), "否".to_string());
    memory.insert(memory_key("Apply", None, "zh-Hans"), "应用".to_string());
    memory.insert(memory_key("Reset", None, "zh-Hans"), "重置".to_string());

    // 游戏相关术语
    memory.insert(memory_key("Player", None, "zh-Hans"), "玩家".to_string());
    memory.insert(memory_key("Game", None, "zh-Hans"), "游戏".to_string());
    memory.insert(memory_key("Level", None, "zh-Hans"), "关卡".to_string());
    memory.insert(memory_key("Score", None, "zh-Hans"), "分数".to_string());
    memory.insert(memory_key("Health", None, "zh-Hans"), "生命值".to_string());
    memory.insert(memory_key("Energy", None, "zh-Hans"), "能量".to_string());
    memory.insert(
        memory_key("Experience", None, "zh-Hans"),
        "经验".to_string(),
    );
    memory.insert(memory_key("Skill", None, "zh-Hans"), "技能".to_string());
    memory.insert(memory_key("Item", None, "zh-Hans"), "物品".to_string());
    memory.insert(memory_key("Inventory", None, "zh-Hans"), "背包".to_string());

    memory
}
