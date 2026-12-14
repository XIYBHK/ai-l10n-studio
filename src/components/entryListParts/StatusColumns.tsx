import React, { useContext, useEffect, useImperativeHandle, useState, memo } from 'react';
import { Segmented } from 'antd';
import { useTranslation } from 'react-i18next';
import type { POEntry } from '../../types/tauri';
import type { AcceptedTranslationUpdate } from '../../store/useTranslationStore';
import { CSS_COLORS } from '../../hooks/useCssColors';
import { WorkspaceCommandContext } from '../CommandPalette';
import styles from '../EntryList.module.css';
import { EntryStatusMotion } from './EntryStatusMotion';
import {
  VirtualizedColumn,
  type ColumnType,
  type EntryRevealRequest,
  type IndexedEntry,
} from './VirtualizedColumn';

export interface StatusColumnsProps {
  entries: POEntry[];
  documentRevision: number;
  acceptedUpdate: AcceptedTranslationUpdate | null;
  hasProgress: boolean;
  groupedEntries: Record<ColumnType, IndexedEntry[]>;
  currentEntry: POEntry | null;
  selectedIndices: number[];
  getEntryStatus: (entry: POEntry) => string;
  onRowClick: (
    entry: POEntry,
    index: number,
    event: React.MouseEvent,
    columnType: ColumnType
  ) => void;
  onConfirm: (index: number, event: React.MouseEvent) => void;
  onConfirmAll: () => void;
  onRemoveAll: (columnType: 'needsReview' | 'translated') => void;
  setActiveColumn: React.Dispatch<React.SetStateAction<ColumnType | null>>;
}

const statusColors = {
  untranslated: CSS_COLORS.statusUntranslated,
  needsReview: CSS_COLORS.statusNeedsReview,
  translated: CSS_COLORS.statusTranslated,
};
const columns: ColumnType[] = ['untranslated', 'needsReview', 'translated'];

function entryColumn(status: string): ColumnType {
  if (status === 'needs-review') return 'needsReview';
  return status === 'translated' ? 'translated' : 'untranslated';
}

export const StatusColumns = memo(function StatusColumns({
  entries,
  documentRevision,
  acceptedUpdate,
  hasProgress,
  groupedEntries,
  currentEntry,
  selectedIndices,
  getEntryStatus,
  onRowClick,
  onConfirm,
  onConfirmAll,
  onRemoveAll,
  setActiveColumn,
}: StatusColumnsProps) {
  const { t } = useTranslation();
  const [visible, setVisible] = useState<ColumnType>('untranslated');
  const [revealRequest, setRevealRequest] = useState<EntryRevealRequest | null>(null);
  const revealCurrentEntry = useContext(WorkspaceCommandContext)?.revealCurrentEntry;
  useImperativeHandle(
    revealCurrentEntry,
    () => () => {
      if (!currentEntry) return;
      const request: EntryRevealRequest = {
        entry: currentEntry,
        finish: () => setRevealRequest((pending) => (pending === request ? null : pending)),
      };
      setVisible(entryColumn(getEntryStatus(currentEntry)));
      setRevealRequest(request);
    },
    [currentEntry, getEntryStatus]
  );
  useEffect(() => {
    setRevealRequest((pending) => (pending?.entry === currentEntry ? pending : null));
    if (currentEntry) setVisible(entryColumn(getEntryStatus(currentEntry)));
  }, [currentEntry, getEntryStatus]);
  useEffect(() => {
    setActiveColumn(visible);
  }, [visible, setActiveColumn]);

  return (
    <EntryStatusMotion
      documentRevision={documentRevision}
      entries={entries}
      acceptedUpdate={acceptedUpdate}
      hasProgress={hasProgress}
      currentEntry={currentEntry}
      getEntryStatus={getEntryStatus}
      visible={visible}
    >
      <div className={styles.statusFilters}>
        <Segmented<ColumnType>
          block
          shape="round"
          size="small"
          value={visible}
          onChange={setVisible}
          aria-label={t('entryList.filterStatus')}
          options={columns.map((column) => ({
            value: column,
            title: `${t(`entryList.${column}`)}: ${groupedEntries[column].length}`,
            label: (
              <span
                className={styles.filterLabel}
                aria-label={`${t(`entryList.${column}`)}: ${groupedEntries[column].length}`}
              >
                {column !== 'untranslated' && (
                  <span
                    className={styles.statusMotionLens}
                    data-entry-motion-lens={column}
                    aria-hidden="true"
                  />
                )}
                <span className={styles.filterText}>{t(`entryList.compact.${column}`)}</span>
                <span className={styles.filterCount} aria-hidden="true">
                  {groupedEntries[column].length}
                </span>
              </span>
            ),
          }))}
        />
      </div>
      <VirtualizedColumn
        key={visible}
        title={t(`entryList.${visible}`)}
        items={groupedEntries[visible]}
        statusColor={statusColors[visible]}
        columnType={visible}
        selectedIndices={selectedIndices}
        currentEntry={currentEntry}
        revealRequest={revealRequest}
        onRowClick={onRowClick}
        onConfirm={onConfirm}
        getEntryStatus={getEntryStatus}
        onConfirmAll={onConfirmAll}
        onRemoveAll={onRemoveAll}
        setActiveColumn={setActiveColumn}
      />
    </EntryStatusMotion>
  );
});
