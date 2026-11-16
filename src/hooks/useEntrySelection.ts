import { useState, useCallback, useEffect, useRef } from 'react';
import { POEntry } from '../types/tauri';
import { useTranslationStore } from '../store/useTranslationStore';

type ColumnType = 'untranslated' | 'needsReview' | 'translated';
type IndexedEntry = { entry: POEntry; index: number };

interface UseEntrySelectionProps {
  entries: POEntry[];
  groupedEntries: Record<ColumnType, IndexedEntry[]>;
  activeColumn: ColumnType | null;
  onEntrySelect: (entry: POEntry) => void;
}

export function useEntrySelection({
  entries,
  groupedEntries,
  activeColumn,
  onEntrySelect,
}: UseEntrySelectionProps) {
  const revision = useTranslationStore((state) => state.documentRevision);
  const currentIndex = useTranslationStore((state) => state.currentIndex);
  const [selectedIndices, setSelectedIndices] = useState<number[]>([]);
  const [lastClickedIndex, setLastClickedIndex] = useState<number | null>(null);
  const [lastClickedColumn, setLastClickedColumn] = useState<ColumnType | null>(null);
  const observedCurrentIndex = useRef(currentIndex);
  const mouseHandledIndex = useRef<number | null>(null);

  useEffect(() => {
    setSelectedIndices([]);
    setLastClickedIndex(null);
    setLastClickedColumn(null);
    observedCurrentIndex.current = useTranslationStore.getState().currentIndex;
    mouseHandledIndex.current = null;
    // A new document resets selection; navigation within it is handled below.
  }, [revision]);

  const clearSelection = useCallback(() => {
    setSelectedIndices([]);
    setLastClickedIndex(null);
    setLastClickedColumn(null);
  }, []);

  const selectSingle = useCallback((index: number, columnType: ColumnType) => {
    setSelectedIndices([index]);
    setLastClickedIndex(index);
    setLastClickedColumn(columnType);
  }, []);

  useEffect(() => {
    if (currentIndex === observedCurrentIndex.current) return;
    observedCurrentIndex.current = currentIndex;
    const handledByMouse = mouseHandledIndex.current === currentIndex;
    mouseHandledIndex.current = null;
    if (handledByMouse) return;
    const column = (Object.keys(groupedEntries) as ColumnType[]).find((columnType) =>
      groupedEntries[columnType].some(({ index }) => index === currentIndex)
    );
    if (column) selectSingle(currentIndex, column);
  }, [currentIndex, groupedEntries, selectSingle]);

  const selectAll = useCallback(() => {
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
  }, [activeColumn, groupedEntries, entries]);

  const toggleSelection = useCallback((index: number) => {
    setSelectedIndices((prev) =>
      prev.includes(index) ? prev.filter((i) => i !== index) : [...prev, index]
    );
  }, []);

  const selectRange = useCallback(
    (index: number, columnType: ColumnType) => {
      if (lastClickedIndex !== null && lastClickedColumn === columnType) {
        const columnEntries = groupedEntries[columnType];
        const columnIndices = columnEntries.map(({ index: entryIndex }) => entryIndex);

        const lastIndexInColumn = columnIndices.indexOf(lastClickedIndex);
        const currentIndexInColumn = columnIndices.indexOf(index);

        if (lastIndexInColumn !== -1 && currentIndexInColumn !== -1) {
          const start = Math.min(lastIndexInColumn, currentIndexInColumn);
          const end = Math.max(lastIndexInColumn, currentIndexInColumn);
          const rangeKeys = columnIndices.slice(start, end + 1);
          setSelectedIndices(rangeKeys);
          return;
        }
      }
      selectSingle(index, columnType);
    },
    [lastClickedIndex, lastClickedColumn, groupedEntries, selectSingle]
  );

  const handleRowClick = useCallback(
    (record: POEntry, index: number, event: React.MouseEvent, columnType: ColumnType) => {
      mouseHandledIndex.current = index;
      onEntrySelect(record);

      if (event.shiftKey) {
        selectRange(index, columnType);
      } else if (event.ctrlKey || event.metaKey) {
        toggleSelection(index);
        setLastClickedIndex(index);
        setLastClickedColumn(columnType);
      } else {
        setSelectedIndices([index]);
        setLastClickedIndex(index);
        setLastClickedColumn(columnType);
      }
    },
    [onEntrySelect, selectRange, toggleSelection]
  );

  const isSelected = useCallback(
    (index: number) => selectedIndices.includes(index),
    [selectedIndices]
  );

  return {
    selectedIndices,
    setSelectedIndices,
    toggleSelection,
    clearSelection,
    selectSingle,
    selectAll,
    selectRange,
    isSelected,
    handleRowClick,
  };
}
