import { useEffect, useEffectEvent, useMemo, useState } from 'react';
import type { App } from 'antd';
import type { TFunction } from 'i18next';
import { save, open } from '@tauri-apps/plugin-dialog';
import { writeTextFile, readTextFile } from '@tauri-apps/plugin-fs';
import type { MemoryEntry } from '../components/MemoryEntriesTable';
import { translationMemoryCommands } from '../services/termCommands';
import { useStatsStore } from '../store';
import type { TranslationMemory } from '../types/tauri';
import type { TranslationMemorySnapshot } from '../types/generated/TranslationMemorySnapshot';
import { getErrorMessage } from '../utils/formatters';
import { createModuleLogger } from '../utils/logger';
import { buildMemoryKey, parseMemoryKey } from '../utils/translationMemory';
import type { useTranslationMemory } from './useTranslationMemory';

const log = createModuleLogger('MemoryManager');

const isTranslationMemory = (value: unknown): value is TranslationMemory => {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('revision' in value) ||
    typeof value.revision !== 'number' ||
    !Number.isSafeInteger(value.revision) ||
    value.revision < 0 ||
    !('memory' in value) ||
    !('last_updated' in value) ||
    typeof value.last_updated !== 'string' ||
    !Number.isFinite(Date.parse(value.last_updated)) ||
    !('stats' in value) ||
    typeof value.stats !== 'object' ||
    value.stats === null
  ) {
    return false;
  }
  const stats = value.stats;
  if (
    !('total_entries' in stats) ||
    !('hits' in stats) ||
    !('misses' in stats) ||
    ![stats.total_entries, stats.hits, stats.misses].every(
      (number) => typeof number === 'number' && Number.isSafeInteger(number) && number >= 0
    )
  )
    return false;
  const memory = value.memory;
  return (
    typeof memory === 'object' &&
    memory !== null &&
    !Array.isArray(memory) &&
    Object.entries(memory).every(([key, target]) => {
      if (typeof target !== 'string') return false;
      try {
        parseMemoryKey(key);
        return true;
      } catch {
        return false;
      }
    })
  );
};

interface MemoryManagerDraftOptions {
  visible: boolean;
  onClose: () => void;
  targetLanguage: string;
  source: Pick<ReturnType<typeof useTranslationMemory>, 'tm' | 'readSnapshot' | 'mutate'>;
  t: TFunction;
  message: Pick<ReturnType<typeof App.useApp>['message'], 'error' | 'success' | 'warning'>;
}

function entriesFromMemory({ memory }: Pick<TranslationMemory, 'memory'>): MemoryEntry[] {
  return Object.entries(memory).map(([memoryKey, target], index) => {
    const { source, language, context } = parseMemoryKey(memoryKey);
    return { key: String(index), source, target, language, context };
  });
}

export function useMemoryManagerDraft({
  visible,
  onClose,
  targetLanguage,
  source: { tm, readSnapshot, mutate },
  t,
  message,
}: MemoryManagerDraftOptions) {
  const [draft, setDraft] = useState<{
    base: TranslationMemorySnapshot;
    entries: MemoryEntry[];
  } | null>(null);
  const [opening, setOpening] = useState<
    | 'loading'
    | 'failed'
    | { snapshot: TranslationMemorySnapshot; previousCache?: TranslationMemorySnapshot }
  >('loading');
  const getCachedSnapshot = useEffectEvent(() => tm);
  const ready = visible && typeof opening === 'object';
  // A competing SWR mutation can leave the pre-open cache in place after our IPC succeeds.
  const cleanMemory = ready
    ? tm && tm !== opening.previousCache
      ? tm
      : opening.snapshot
    : undefined;
  const baseMemory = ready ? (draft?.base ?? cleanMemory) : undefined;
  const memories = useMemo(
    () => (baseMemory ? (draft?.entries ?? entriesFromMemory(baseMemory)) : []),
    [baseMemory, draft]
  );
  const setDraftEntries = (entries: MemoryEntry[]) => {
    if (baseMemory) setDraft({ base: baseMemory, entries });
  };
  const [loading, setLoading] = useState(false);
  const [newLanguage, setNewLanguage] = useState(targetLanguage || 'zh-Hans');
  const [newSource, setNewSource] = useState('');
  const [newTarget, setNewTarget] = useState('');

  useEffect(() => {
    setNewLanguage(targetLanguage || 'zh-Hans');
  }, [targetLanguage]);

  useEffect(() => {
    let current = true;
    setOpening('loading');
    if (visible) {
      const previousCache = getCachedSnapshot();
      void readSnapshot().then(
        (snapshot) => {
          if (current) setOpening(snapshot ? { snapshot, previousCache } : 'failed');
        },
        () => {
          if (current) setOpening('failed');
        }
      );
    } else {
      setDraft(null);
      setNewSource('');
      setNewTarget('');
    }
    return () => {
      current = false;
    };
  }, [visible, readSnapshot]);

  const handleSave = async () => {
    setLoading(true);
    try {
      const memoryMap: Record<string, string> = {};
      memories.forEach((entry) => {
        if (!entry.source.trim() || !entry.target.trim() || !entry.language.trim()) {
          throw new Error(t('messages.requireSourceAndTarget'));
        }
        const key = buildMemoryKey(entry.source, entry.context, entry.language);
        if (Object.prototype.hasOwnProperty.call(memoryMap, key))
          throw new Error(t('memoryManager.duplicate', { source: entry.source }));
        memoryMap[key] = entry.target;
      });

      if (!baseMemory) return;
      await translationMemoryCommands.save({
        content_base: baseMemory.content_base,
        revision: baseMemory.revision,
        memory: memoryMap,
        stats: {
          ...baseMemory.stats,
          total_entries: memories.length,
        },
        last_updated: new Date().toISOString(),
      });

      message.success(t('messages.memorySaved'));
      await mutate();
      setDraft(null);
      onClose();
    } catch (error) {
      log.logError(error, '保存记忆库失败');
      message.error(
        t('errors.saveFailed', {
          error: getErrorMessage(error),
        })
      );
    } finally {
      setLoading(false);
    }
  };

  const handleDelete = (key: string) => {
    setDraftEntries(memories.filter((entry) => entry.key !== key));
  };

  const handleClearAll = async () => {
    try {
      setLoading(true);
      if (!baseMemory) return;
      const cleared = await translationMemoryCommands.save({
        content_base: baseMemory.content_base,
        revision: baseMemory.revision,
        memory: {},
        stats: {
          total_entries: 0,
          hits: 0,
          misses: 0,
        },
        last_updated: new Date().toISOString(),
      });

      await mutate(cleared, false);
      setDraft(null);

      // getState() 为非响应式调用：此处只需读取当前值以执行一次性重置，不需要订阅变化
      const { cumulativeStats, setCumulativeStats } = useStatsStore.getState();
      setCumulativeStats({
        ...cumulativeStats,
        tm_learned: 0,
      });

      message.success(t('messages.memoryCleared'));
    } catch (error) {
      log.logError(error, '清空记忆库失败');
      message.error(t('errors.saveFailed', { error: String(error) }));
    } finally {
      setLoading(false);
    }
  };

  const handleLoadBuiltin = async () => {
    if (!baseMemory) return;
    try {
      setLoading(true);

      const builtin = await translationMemoryCommands.getBuiltinPhrases();
      const existing = new Set(
        memories.map((entry) => buildMemoryKey(entry.source, entry.context, entry.language))
      );
      const additions = entriesFromMemory(builtin).filter(
        (entry) => !existing.has(buildMemoryKey(entry.source, entry.context, entry.language))
      );
      const addedCount = additions.length;
      setDraftEntries([
        ...memories,
        ...additions.map((entry, index) => ({ ...entry, key: `builtin:${Date.now()}:${index}` })),
      ]);
      message.success(t('messages.builtinLoaded', { count: addedCount }));
    } catch (error) {
      log.logError(error, '加载内置词库失败');
      message.error(
        t('errors.loadFailed', {
          error: error instanceof Error ? error.message : t('errors.unknown'),
        })
      );
    } finally {
      setLoading(false);
    }
  };

  const handleExport = async () => {
    if (!baseMemory) return;
    try {
      const filePath = await save({
        title: t('fileDialogs.exportMemory'),
        filters: [
          {
            name: t('fileDialogs.jsonFiles'),
            extensions: ['json'],
          },
        ],
        defaultPath: 'translation_memory.json',
      });

      if (filePath) {
        const memoryMap: Record<string, string> = {};
        memories.forEach((entry) => {
          const key = buildMemoryKey(entry.source, entry.context, entry.language);
          memoryMap[key] = entry.target;
        });

        const exportData = {
          revision: 0,
          memory: memoryMap,
          last_updated: new Date().toISOString(),
          stats: {
            total_entries: memories.length,
            hits: 0,
            misses: 0,
          },
        };

        await writeTextFile(filePath, JSON.stringify(exportData, null, 2));
        message.success(t('messages.memoryExported'));
      }
    } catch (error) {
      log.logError(error, '导出记忆库失败');
      message.error(
        t('errors.exportFailed', {
          error: error instanceof Error ? error.message : t('errors.unknown'),
        })
      );
    }
  };

  const handleImport = async () => {
    if (!baseMemory) return;
    try {
      const filePath = await open({
        title: t('fileDialogs.importMemory'),
        filters: [
          {
            name: t('fileDialogs.jsonFiles'),
            extensions: ['json'],
          },
        ],
        multiple: false,
      });

      if (filePath && typeof filePath === 'string') {
        const content = await readTextFile(filePath);
        const data: unknown = JSON.parse(content);

        if (isTranslationMemory(data)) {
          const entries = entriesFromMemory(data);
          setDraftEntries(entries);
          message.success(t('messages.memoryImported', { count: entries.length }));
        } else {
          message.error(t('memoryManager.invalidImport'));
        }
      }
    } catch (error) {
      log.logError(error, '导入记忆库失败');
      message.error(
        t('errors.importFailed', {
          error: error instanceof Error ? error.message : t('errors.unknown'),
        })
      );
    }
  };

  const handleAdd = () => {
    if (!baseMemory) return;
    if (!newSource.trim() || !newTarget.trim()) {
      message.warning(t('messages.requireSourceAndTarget'));
      return;
    }

    const newEntry: MemoryEntry = {
      key: `${Date.now()}`,
      source: newSource,
      target: newTarget,
      language: newLanguage,
      context: null,
    };

    if (
      memories.some(
        (entry) =>
          buildMemoryKey(entry.source, entry.context, entry.language) ===
          buildMemoryKey(newSource, null, newLanguage)
      )
    ) {
      message.warning(t('memoryManager.duplicate', { source: newSource }));
      return;
    }

    setDraftEntries([...memories, newEntry]);
    setNewSource('');
    setNewTarget('');
    message.success(t('messages.entryAdded'));
  };

  const handleEdit = (key: string, field: 'source' | 'target', value: string) => {
    setDraftEntries(
      memories.map((entry) => (entry.key === key ? { ...entry, [field]: value } : entry))
    );
  };

  return {
    memories,
    dirty: draft !== null,
    loading: loading || opening === 'loading',
    ready,
    newLanguage,
    setNewLanguage,
    newSource,
    setNewSource,
    newTarget,
    setNewTarget,
    handleSave,
    handleDelete,
    handleClearAll,
    handleLoadBuiltin,
    handleExport,
    handleImport,
    handleAdd,
    handleEdit,
  };
}
