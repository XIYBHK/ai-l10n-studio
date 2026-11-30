import {
  createContext,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
} from 'react';
import { FileTextOutlined, SearchOutlined, ThunderboltOutlined } from '@ant-design/icons';
import { Modal } from 'antd';
import { useTranslation } from 'react-i18next';
import { editorDraftKey, useTranslationStore } from '../store/useTranslationStore';
import type { POEntry } from '../types/tauri';
import { pluralCount } from '../utils/poDocument';
import { checkPluralTranslationQa, checkTranslationQa } from '../utils/qaChecker';
import styles from './CommandPalette.module.css';

export type WorkspaceLibrary = 'memory' | 'terms';

export const WorkspaceCommandContext = createContext<{
  toggleAssistant: RefObject<(() => void) | null>;
  openLibrary: RefObject<((library: WorkspaceLibrary) => void) | null>;
  revealCurrentEntry: RefObject<(() => void) | null>;
} | null>(null);

export interface PaletteCommand {
  id: string;
  label: string;
  shortcut?: string;
  execute: () => void;
}

interface CommandPaletteProps {
  open: boolean;
  onClose: () => void;
  commands: PaletteCommand[];
  onEntrySelect: (index: number, entry: POEntry) => void;
}

export function useCommandPaletteShortcut(onOpen: () => void) {
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (
        event.key.toLowerCase() !== 'k' ||
        !(event.metaKey || event.ctrlKey) ||
        event.altKey ||
        event.shiftKey ||
        event.isComposing ||
        event.keyCode === 229
      )
        return;
      if (
        event.defaultPrevented ||
        Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]')).some(
          (dialog) =>
            dialog.getClientRects().length > 0 && getComputedStyle(dialog).visibility !== 'hidden'
        )
      )
        return;
      event.preventDefault();
      if (!event.repeat) onOpen();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [onOpen]);
}

export function CommandPalette({ open, onClose, commands, onEntrySelect }: CommandPaletteProps) {
  const { t } = useTranslation();
  const input = useRef<HTMLInputElement>(null);
  const pendingAction = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!open) return;
    const frame = requestAnimationFrame(() => input.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [open]);
  return (
    <Modal
      open={open}
      onCancel={onClose}
      title={t('commandPalette.title')}
      footer={null}
      closable={false}
      centered
      width={620}
      destroyOnHidden
      afterOpenChange={(isOpen) => {
        if (isOpen) input.current?.focus();
      }}
      afterClose={() => {
        const action = pendingAction.current;
        pendingAction.current = null;
        action?.();
      }}
      classNames={{
        mask: styles.mask,
        container: styles.surface,
        header: 'sr-only',
        body: styles.body,
      }}
    >
      <PaletteSearch
        commands={commands}
        onEntrySelect={onEntrySelect}
        input={input}
        onRun={(action) => {
          if (!open || pendingAction.current) return;
          pendingAction.current = action;
          onClose();
        }}
      />
    </Modal>
  );
}

type PaletteItem = PaletteCommand & { description?: string; line?: number; entry?: true };

function PaletteSearch({
  commands,
  onEntrySelect,
  onRun,
  input,
}: Pick<CommandPaletteProps, 'commands' | 'onEntrySelect'> & {
  onRun: (action: () => void) => void;
  input: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation();
  const [query, setQuery] = useState('');
  const [qaOnly, setQaOnly] = useState(false);
  const [activeId, setActiveId] = useState<string | null>(null);
  const search = query.trim().toLowerCase();
  const deferredSearch = useDeferredValue(search);
  const searching = search !== deferredSearch;
  const listId = useId();
  const activeRow = useRef<HTMLDivElement>(null);
  const confirmQuery = useRef<string | null>(null);
  const entries = useTranslationStore((state) => state.entries);
  const drafts = useTranslationStore((state) => state.drafts);
  const metadata = useTranslationStore((state) => state.document?.metadata);

  const commandItems = [
    ...commands,
    ...(entries.length
      ? [
          {
            id: 'qa-filter',
            label: qaOnly ? t('commandPalette.showAllEntries') : t('commandPalette.qaOnly'),
            execute: () => {
              setQaOnly((value) => !value);
              setQuery('');
              setActiveId(null);
              input.current?.focus();
            },
          },
        ]
      : []),
  ].filter(({ label }) => label.toLowerCase().includes(deferredSearch));

  const entryItems = useMemo(() => {
    const matches: PaletteItem[] = [];
    if (!deferredSearch && !qaOnly) return matches;
    for (let index = 0; index < entries.length && matches.length < 20; index++) {
      const entry = entries[index];
      if (!entry.msgid || entry.obsolete) continue;
      const plural = entry.msgid_plural;
      const targets = plural
        ? Array.from(
            { length: pluralCount(entry, metadata ?? {}) },
            (_, slot) =>
              drafts[editorDraftKey(index, slot)]?.value ?? entry.msgstr_plural[slot] ?? ''
          )
        : [drafts[editorDraftKey(index, null)]?.value ?? entry.msgstr];
      const matchesQuery = (text: string) => text.toLowerCase().includes(deferredSearch);
      const matchingTarget = targets.find(matchesQuery);
      if (!matchingTarget && ![entry.msgid, plural ?? '', entry.msgctxt].some(matchesQuery))
        continue;
      if (
        qaOnly &&
        !targets.some(
          (target) =>
            (plural
              ? checkPluralTranslationQa(entry.msgid, plural, target)
              : checkTranslationQa(entry.msgid, target)
            ).length
        )
      )
        continue;
      matches.push({
        id: 'entry-' + index,
        label: plural && !matchesQuery(entry.msgid) && matchesQuery(plural) ? plural : entry.msgid,
        description: [matchingTarget || targets.find(Boolean), entry.msgctxt]
          .filter(Boolean)
          .join(' · '),
        line: entry.line_start,
        entry: true,
        execute: () => onEntrySelect(index, entry),
      });
    }
    return matches;
  }, [deferredSearch, qaOnly, entries, drafts, metadata, onEntrySelect]);

  const items: PaletteItem[] = qaOnly
    ? [...entryItems, ...commandItems]
    : [...commandItems, ...entryItems];
  const activeIndex = Math.max(
    0,
    items.findIndex((item) => item.id === activeId)
  );
  const active = items[activeIndex];
  const optionId = (item: PaletteItem) => listId + '-' + item.id;

  useEffect(() => {
    activeRow.current?.scrollIntoView({ block: 'nearest' });
  }, [active?.id]);

  useEffect(() => {
    if (searching || confirmQuery.current !== search) return;
    confirmQuery.current = null;
    if (active?.id === 'qa-filter') active.execute();
    else if (active) onRun(active.execute);
  }, [active, onRun, search, searching]);

  function execute(item: PaletteItem) {
    if (searching) return;
    if (item.id === 'qa-filter') item.execute();
    else onRun(item.execute);
  }

  function handleKey(event: ReactKeyboardEvent) {
    if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
      if (event.key === 'Escape') event.stopPropagation();
      return;
    }
    if (
      (event.ctrlKey || event.metaKey) &&
      event.key.toLowerCase() === 'k' &&
      !event.shiftKey &&
      !event.altKey
    ) {
      event.preventDefault();
      event.stopPropagation();
      input.current?.focus();
    } else if (!event.altKey && !event.ctrlKey && !event.metaKey) {
      if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
        event.preventDefault();
        if (!searching && items.length) {
          const step = event.key === 'ArrowUp' ? -1 : 1;
          setActiveId(items[(activeIndex + step + items.length) % items.length].id);
        }
      } else if (event.key === 'Enter') {
        event.preventDefault();
        if (searching) confirmQuery.current = search;
        else if (active) execute(active);
      }
    }
  }

  function renderGroup(group: PaletteItem[], title: string, key: string) {
    if (!group.length) return null;
    const headingId = listId + '-' + key;
    return (
      <div role="group" aria-labelledby={headingId} className={styles.group}>
        <div id={headingId} className={styles.groupTitle}>
          {title}
        </div>
        {group.map((item) => (
          <div
            ref={item === active ? activeRow : undefined}
            key={item.id}
            id={optionId(item)}
            role="option"
            aria-selected={item === active}
            aria-disabled={searching || undefined}
            className={styles.option}
            onMouseMove={() => setActiveId(item.id)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => execute(item)}
          >
            {item.entry ? (
              <FileTextOutlined aria-hidden="true" />
            ) : (
              <ThunderboltOutlined aria-hidden="true" />
            )}
            <div className={styles.optionText}>
              <div className={styles.optionTitle}>{item.label}</div>
              {item.description && <div className={styles.description}>{item.description}</div>}
            </div>
            {item.shortcut && <kbd className={styles.badge}>{item.shortcut}</kbd>}
            {item.line !== undefined && (
              <span className={styles.line}>
                {t('workspace.editor.lineNumber', { count: item.line })}
              </span>
            )}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div onKeyDown={handleKey}>
      <div className={styles.search}>
        <SearchOutlined aria-hidden="true" />
        <input
          ref={input}
          role="combobox"
          type="text"
          aria-label={t('commandPalette.search')}
          aria-autocomplete="list"
          aria-expanded="true"
          aria-controls={listId}
          aria-activedescendant={!searching && active ? optionId(active) : undefined}
          value={query}
          placeholder={t('commandPalette.search')}
          onChange={(event) => {
            confirmQuery.current = null;
            setQuery(event.target.value);
            setActiveId(null);
          }}
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label={t('commandPalette.results')}
        aria-busy={searching}
        className={styles.list}
      >
        {qaOnly && renderGroup(entryItems, t('commandPalette.qaEntries'), 'entries')}
        {renderGroup(commandItems, t('commandPalette.commands'), 'commands')}
        {!qaOnly && renderGroup(entryItems, t('commandPalette.entries'), 'entries')}
      </div>
      {!qaOnly && !items.length && !searching && (
        <div role="status" className={styles.empty}>
          {t('commandPalette.noResults')}
        </div>
      )}
      {qaOnly && !entryItems.length && !searching && (
        <div role="status" className={styles.empty}>
          {t('commandPalette.noQaEntries')}
        </div>
      )}
      <div className={styles.hints}>
        <span>
          <kbd className={styles.badge}>↑↓</kbd> {t('commandPalette.move')}
        </span>
        <span>
          <kbd className={styles.badge}>↵</kbd> {t('commandPalette.run')}
        </span>
        <span>
          <kbd className={styles.badge}>Esc</kbd> {t('common.close')}
        </span>
      </div>
    </div>
  );
}
