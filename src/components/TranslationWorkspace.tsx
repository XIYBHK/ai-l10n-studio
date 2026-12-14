import {
  useState,
  useEffect,
  useRef,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useImperativeHandle,
} from 'react';
import { Button } from 'antd';
import { RobotOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { POEntry } from '../types/tauri';
import { EntryList } from './EntryList';
import { EditorPane } from './EditorPane';
import { FileInfoBar } from './FileInfoBar';
import { WelcomeState } from './WelcomeState';
import { WorkspaceCommandContext } from './CommandPalette';
import styles from './TranslationWorkspace.module.css';
import { useTranslationStore, selectDocumentDirty } from '../store/useTranslationStore';
import type { MemoryAdmissionPanelProps } from './MemoryAdmissionPanel';
import { TranslationRunNotice } from './TranslationRunNotice';
import type { InterruptedTranslation } from '../types/translationRun';

const AIWorkspace = lazy(() =>
  import('./AIWorkspace').then((module) => ({ default: module.AIWorkspace }))
);

interface TranslationWorkspaceProps {
  entries: POEntry[];
  currentEntry: POEntry | null;
  isTranslating: boolean;
  isLoadingFile?: boolean;
  progress: number;
  currentFilePath: string | null;
  onEntrySelect: (entry: POEntry) => void;
  onConfirmEntries: (indices: number[]) => Promise<void>;
  onTranslateSelected: (indices: number[]) => void;
  onContextualRefine: (indices: number[]) => void;
  onResetStats: () => void;
  onOpenFile?: () => void;
  memoryCandidates?: MemoryAdmissionPanelProps['candidates'];
  onConfirmMemoryCandidates?: MemoryAdmissionPanelProps['onConfirm'];
  onDismissMemoryCandidates?: MemoryAdmissionPanelProps['onCancel'];
  interruptedRun?: InterruptedTranslation | null;
  onResumeInterruptedRun?: () => void;
  onDismissInterruptedRun?: () => void;
}

export function TranslationWorkspace({
  entries,
  currentEntry,
  isTranslating,
  isLoadingFile,
  progress,
  currentFilePath,
  onEntrySelect,
  onConfirmEntries,
  onTranslateSelected,
  onContextualRefine,
  onResetStats,
  onOpenFile,
  memoryCandidates = [],
  onConfirmMemoryCandidates,
  onDismissMemoryCandidates,
  interruptedRun,
  onResumeInterruptedRun,
  onDismissInterruptedRun,
}: TranslationWorkspaceProps) {
  const { t } = useTranslation();
  const dirty = useTranslationStore(selectDocumentDirty);
  const currentIndex = useTranslationStore((state) => state.currentIndex);
  const previousEntry = useTranslationStore((state) => state.previousEntry);
  const nextEntry = useTranslationStore((state) => state.nextEntry);
  const [leftWidth, setLeftWidth] = useState(320);
  const [isResizing, setIsResizing] = useState(false);
  const [assistantOpen, setAssistantOpen] = useState(false);
  const commands = useContext(WorkspaceCommandContext);
  const toggleAssistant = useCallback(() => setAssistantOpen((value) => !value), []);
  useImperativeHandle(commands?.toggleAssistant, () => toggleAssistant, [toggleAssistant]);
  const [compactAssistant, setCompactAssistant] = useState(() => window.innerWidth <= 1180);
  const panelsRef = useRef<HTMLDivElement>(null);
  const assistantToggleRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const media = window.matchMedia('(max-width: 1180px)');
    setCompactAssistant(media.matches);
    const update = (event: MediaQueryListEvent) => {
      setCompactAssistant(event.matches);
      setAssistantOpen(false);
    };
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (isTranslating) setAssistantOpen(true);
  }, [isTranslating]);

  useEffect(() => {
    if (!isResizing) return;
    const move = (event: MouseEvent) => {
      const bounds = panelsRef.current?.getBoundingClientRect();
      if (bounds)
        setLeftWidth(
          Math.max(260, Math.min(440, bounds.width * 0.45, event.clientX - bounds.left))
        );
    };
    const up = () => setIsResizing(false);
    document.addEventListener('mousemove', move);
    document.addEventListener('mouseup', up);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      document.removeEventListener('mousemove', move);
      document.removeEventListener('mouseup', up);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [isResizing]);

  if (!entries.length && !currentFilePath) return <WelcomeState onOpenFile={onOpenFile} />;

  return (
    <section className={styles.workspace} aria-label={t('workspace.title')}>
      <a href="#main-editor" className="skip-to-content">
        {t('workspace.skipToEditor')}
      </a>
      <FileInfoBar filePath={currentFilePath} dirty={dirty}>
        <Button
          ref={assistantToggleRef}
          className={styles.assistantToggle}
          size="small"
          icon={<RobotOutlined aria-hidden="true" />}
          onClick={toggleAssistant}
          aria-expanded={assistantOpen}
          aria-controls="workspace-assistant"
        >
          {t('aiWorkspace.title')}
          {memoryCandidates.length > 0 && (
            <span className={styles.reviewCount}>
              {t('memoryAdmission.pendingCount', { count: memoryCandidates.length })}
            </span>
          )}
        </Button>
      </FileInfoBar>
      {interruptedRun && onResumeInterruptedRun && onDismissInterruptedRun && (
        <TranslationRunNotice
          run={interruptedRun}
          busy={isTranslating || isLoadingFile}
          onSelect={(index) => {
            const entry = entries[index];
            if (entry) onEntrySelect(entry);
          }}
          onResume={onResumeInterruptedRun}
          onDismiss={onDismissInterruptedRun}
        />
      )}
      <div className={styles.panels} ref={panelsRef}>
        <div className={`glass-surface ${styles.entries}`} style={{ width: leftWidth }}>
          <EntryList
            entries={entries}
            currentEntry={currentEntry}
            isTranslating={isTranslating}
            isLoadingFile={isLoadingFile}
            progress={progress}
            onEntrySelect={onEntrySelect}
            onTranslateSelected={onTranslateSelected}
            onContextualRefine={onContextualRefine}
            onConfirmEntries={onConfirmEntries}
          />
          <div
            className={`${styles.resizeHandle} ${isResizing ? styles.resizing : ''}`}
            role="separator"
            aria-orientation="vertical"
            aria-label={t('workspace.resizeList')}
            aria-valuemin={260}
            aria-valuemax={440}
            aria-valuenow={Math.round(leftWidth)}
            tabIndex={0}
            onMouseDown={() => setIsResizing(true)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
                event.preventDefault();
                setLeftWidth((value) =>
                  Math.max(260, Math.min(440, value + (event.key === 'ArrowLeft' ? -16 : 16)))
                );
              }
            }}
          />
        </div>
        <main className={styles.editor}>
          <EditorPane
            entry={currentEntry}
            onConfirmEntries={onConfirmEntries}
            onNavigatePrev={previousEntry}
            onNavigateNext={nextEntry}
            canNavigatePrev={entries.some(
              (entry, index) => index < currentIndex && !entry.obsolete && !!entry.msgid
            )}
            canNavigateNext={entries.some(
              (entry, index) => index > currentIndex && !entry.obsolete && !!entry.msgid
            )}
          />
        </main>
        <div
          className={styles.assistant}
          data-open={!compactAssistant && assistantOpen}
          inert={!compactAssistant && !assistantOpen}
          aria-hidden={!compactAssistant && !assistantOpen}
        >
          <Suspense fallback={null}>
            <AIWorkspace
              isTranslating={isTranslating}
              onResetStats={onResetStats}
              compact={compactAssistant}
              open={assistantOpen}
              onClose={() => {
                assistantToggleRef.current?.focus();
                setAssistantOpen(false);
              }}
              memoryCandidates={memoryCandidates}
              onConfirmMemoryCandidates={onConfirmMemoryCandidates}
              onDismissMemoryCandidates={onDismissMemoryCandidates}
            />
          </Suspense>
        </div>
      </div>
    </section>
  );
}
