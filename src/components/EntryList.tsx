import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  memo,
  useCallback,
  useMemo,
} from 'react';
import { App, Progress } from 'antd';
import { useTranslation } from 'react-i18next';
import { POEntry } from '../types/tauri';
import { useTranslationStore } from '../store/useTranslationStore';
import { isEntryTranslated } from '../utils/poDocument';
import { createModuleLogger } from '../utils/logger';
import { announceToScreenReader } from '../utils/accessibility';
import styles from './EntryList.module.css';

import { useEntrySelection } from '../hooks/useEntrySelection';
import { StatusColumns, BatchActions, ColumnType, IndexedEntry } from './entryListParts';

const log = createModuleLogger('EntryList');

interface EntryListProps {
  entries: POEntry[];
  currentEntry: POEntry | null;
  isTranslating: boolean;
  isLoadingFile?: boolean;
  progress: number;
  onEntrySelect: (entry: POEntry) => void;
  onTranslateSelected?: (indices: number[]) => void;
  onContextualRefine?: (indices: number[]) => void;
  onConfirmEntries: (indices: number[]) => Promise<void>;
}

export const EntryList = memo(function EntryList({
  entries,
  currentEntry,
  isTranslating,
  isLoadingFile = false,
  progress,
  onEntrySelect,
  onTranslateSelected,
  onContextualRefine,
  onConfirmEntries,
}: EntryListProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const clearTranslations = useTranslationStore((state) => state.clearTranslations);
  const metadata = useTranslationStore((state) => state.document?.metadata);
  const revision = useTranslationStore((state) => state.documentRevision);
  const acceptedUpdate = useTranslationStore((state) => state.acceptedTranslationUpdate);

  const containerRef = useRef<HTMLDivElement>(null);

  const getEntryStatus = useCallback(
    (entry: POEntry) => {
      if (!entry.msgid || entry.obsolete) return 'empty';
      const translated = isEntryTranslated(entry, metadata ?? {});
      if (translated && entry.needsReview) return 'needs-review';
      if (translated) return 'translated';
      return 'untranslated';
    },
    [metadata]
  );

  // 按状态分组条目
  const groupedEntries = useMemo(() => {
    const groups: Record<ColumnType, IndexedEntry[]> = {
      untranslated: [],
      needsReview: [],
      translated: [],
    };

    entries.forEach((entry, index) => {
      const status = getEntryStatus(entry);
      if (status === 'untranslated') groups.untranslated.push({ entry, index });
      if (status === 'needs-review') groups.needsReview.push({ entry, index });
      if (status === 'translated') groups.translated.push({ entry, index });
    });

    log.info('条目分组', {
      total: entries.length,
      untranslated: groups.untranslated.length,
      needsReview: groups.needsReview.length,
      translated: groups.translated.length,
    });

    return groups;
  }, [entries, getEntryStatus]);

  // 当前激活列
  const [activeColumn, setActiveColumn] = useState<ColumnType | null>(null);

  const { selectedIndices, setSelectedIndices, clearSelection, selectSingle, handleRowClick } =
    useEntrySelection({
      entries,
      groupedEntries,
      activeColumn,
      onEntrySelect,
    });
  const rowClick = useRef(handleRowClick);
  useLayoutEffect(() => {
    rowClick.current = handleRowClick;
  }, [handleRowClick]);
  const onRowClick = useCallback(
    (...args: Parameters<typeof handleRowClick>) => rowClick.current(...args),
    []
  );

  const confirmEntries = useCallback(
    (indices: number[]) => {
      void onConfirmEntries(indices).catch((error) => {
        log.logError(error, 'Confirm translations failed');
        message.error(t('document.confirmFailed', { error: String(error) }));
      });
    },
    [onConfirmEntries, message, t]
  );

  // 确认翻译
  const handleConfirm = useCallback(
    (index: number, event: React.MouseEvent) => {
      event.stopPropagation();
      confirmEntries([index]);
    },
    [confirmEntries]
  );

  // 确认所有待确认条目
  const handleConfirmAll = useCallback(() => {
    confirmEntries(groupedEntries.needsReview.map(({ index }) => index));
  }, [groupedEntries.needsReview, confirmEntries]);

  // 确认已选中条目
  const handleConfirmSelected = () => {
    confirmEntries(
      selectedIndices.filter(
        (index) => entries[index] && getEntryStatus(entries[index]) === 'needs-review'
      )
    );
    clearSelection();
  };

  // 翻译已选中条目
  const handleTranslateSelected = () => {
    if (onTranslateSelected && selectedIndices.length > 0) {
      onTranslateSelected(selectedIndices);
    }
  };

  // 精翻已选中条目
  const handleContextualRefine = useCallback(() => {
    if (onContextualRefine && selectedIndices.length > 0) {
      onContextualRefine(
        selectedIndices.filter(
          (index) => entries[index] && getEntryStatus(entries[index]) === 'needs-review'
        )
      );
    }
  }, [entries, getEntryStatus, onContextualRefine, selectedIndices]);

  // 移除指定列的所有翻译
  const handleRemoveAll = useCallback(
    (columnType: 'needsReview' | 'translated') => {
      const targetEntries = groupedEntries[columnType];
      const currentIndex = targetEntries.find(({ entry }) => entry === currentEntry)?.index;
      clearTranslations(targetEntries.map(({ index }) => index));
      if (currentIndex !== undefined) {
        selectSingle(currentIndex, 'untranslated');
      } else {
        clearSelection();
      }
      containerRef.current?.focus();
    },
    [groupedEntries, currentEntry, clearTranslations, clearSelection, selectSingle]
  );

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey) return;
      if (
        (event.ctrlKey || event.metaKey) &&
        !event.shiftKey &&
        (event.key === 'ArrowUp' || event.key === 'ArrowDown')
      ) {
        event.preventDefault();
        containerRef.current?.focus();
        const state = useTranslationStore.getState();
        if (event.key === 'ArrowUp') state.previousEntry();
        else state.nextEntry();
        return;
      }
      // Ctrl+A 或 Cmd+A 全选当前列
      if ((event.ctrlKey || event.metaKey) && event.key === 'a') {
        event.preventDefault();

        if (activeColumn) {
          const columnEntries = groupedEntries[activeColumn];
          const columnKeys = columnEntries.map(({ index }) => index);
          setSelectedIndices(columnKeys);
        } else {
          const allKeys = entries.flatMap((entry, index) =>
            entry.obsolete || !entry.msgid ? [] : [index]
          );
          setSelectedIndices(allKeys);
        }
      }
      // Ctrl+C 或 Cmd+C 复制选中内容
      else if ((event.ctrlKey || event.metaKey) && event.key === 'c') {
        if (selectedIndices.length > 0) {
          event.preventDefault();
          const selectedTexts = selectedIndices
            .map((index) => {
              const entry = entries[index];
              return `${entry.msgid || ''}\t${entry.msgstr || ''}`;
            })
            .join('\n');

          navigator.clipboard.writeText(selectedTexts).then(() => {
            log.info(`已复制条目到剪贴板`, { count: selectedIndices.length });
            announceToScreenReader(
              t('entryList.copied', { count: selectedIndices.length }),
              'polite'
            );
          });
        }
      }
      // Escape 取消选择
      else if (event.key === 'Escape') {
        event.preventDefault();
        clearSelection();
      }
      // Ctrl+D 或 Cmd+D 取消选择
      else if ((event.ctrlKey || event.metaKey) && event.key === 'd') {
        event.preventDefault();
        clearSelection();
      }
      // Ctrl+Shift+R 精翻选中的待确认条目
      else if (
        (event.ctrlKey || event.metaKey) &&
        event.shiftKey &&
        event.key.toLowerCase() === 'r'
      ) {
        event.preventDefault();
        if (selectedIndices.length > 0 && !isTranslating && !isLoadingFile) {
          const hasNeedsReview = selectedIndices.some((index) => {
            const entry = entries[index];
            return entry && getEntryStatus(entry) === 'needs-review';
          });

          if (hasNeedsReview) {
            handleContextualRefine();
            log.info('快捷键触发精翻', { count: selectedIndices.length });
            announceToScreenReader(
              t('entryList.refining', { count: selectedIndices.length }),
              'polite'
            );
          }
        }
      }
    };

    const container = containerRef.current;
    if (container) {
      container.addEventListener('keydown', handleKeyDown);
      container.setAttribute('tabIndex', '0');
    }

    return () => {
      if (container) {
        container.removeEventListener('keydown', handleKeyDown);
      }
    };
  }, [
    entries,
    selectedIndices,
    activeColumn,
    groupedEntries,
    getEntryStatus,
    isTranslating,
    isLoadingFile,
    handleContextualRefine,
    setSelectedIndices,
    clearSelection,
    t,
  ]);

  return (
    <div
      ref={containerRef}
      className={styles.container}
      role="region"
      id="entry-list"
      aria-label={t('entryList.title')}
      tabIndex={0}
    >
      <div className={styles.header}>
        <span className={styles.headerText} aria-live="polite" aria-atomic="true">
          {t('entryList.total', {
            count:
              groupedEntries.untranslated.length +
              groupedEntries.needsReview.length +
              groupedEntries.translated.length,
          })}{' '}
          {selectedIndices.length > 0 && t('entryList.selected', { count: selectedIndices.length })}
        </span>
        {selectedIndices.length > 0 && (
          <BatchActions
            selectedIndices={selectedIndices}
            entries={entries}
            getEntryStatus={getEntryStatus}
            onConfirmSelected={handleConfirmSelected}
            onContextualRefine={handleContextualRefine}
            onTranslateSelected={handleTranslateSelected}
            translationDisabled={isTranslating || isLoadingFile}
          />
        )}
      </div>

      {isTranslating && (
        <div className={styles.progressContainer}>
          <Progress
            percent={Math.round(progress)}
            size="small"
            status="active"
            aria-label={t('aiWorkspace.translating')}
          />
        </div>
      )}

      <StatusColumns
        entries={entries}
        documentRevision={revision}
        acceptedUpdate={acceptedUpdate}
        hasProgress={isTranslating}
        groupedEntries={groupedEntries}
        currentEntry={currentEntry}
        selectedIndices={selectedIndices}
        getEntryStatus={getEntryStatus}
        onRowClick={onRowClick}
        onConfirm={handleConfirm}
        onConfirmAll={handleConfirmAll}
        onRemoveAll={handleRemoveAll}
        setActiveColumn={setActiveColumn}
      />
    </div>
  );
});
