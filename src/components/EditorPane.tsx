import { useState, useEffect, memo, useCallback, useMemo } from 'react';
import { App, Button, Select } from 'antd';
import { useTranslation } from 'react-i18next';
import { POEntry } from '../types/tauri';
import { useTranslationStore } from '../store';
import { announceToScreenReader, shouldIgnoreBackgroundShortcut } from '../utils/accessibility';
import { createModuleLogger } from '../utils/logger';
import { useTermDetection } from '../hooks/useTermDetection';
import { useEditorState } from '../hooks/useEditorState';
import { pluralCount } from '../utils/poDocument';
import { checkPluralTranslationQa, checkTranslationQa } from '../utils/qaChecker';
import { EditorToolbar } from './editor/EditorToolbar';
import { SourceSection } from './editor/SourceSection';
import { EditorTermText } from './editor/EditorTermText';
import { useEditorTerms } from './editor/useEditorTerms';
import { TargetSection } from './editor/TargetSection';
import { EditorAssist } from './editor/EditorAssist';
import { StatusBar } from './editor/StatusBar';
import { EditorPaneQaNotice } from './EditorPaneQaNotice';
import { EmptyState } from './ui/EmptyState';
import styles from './EditorPane.module.css';

const log = createModuleLogger('EditorPane');

interface EditorPaneProps {
  entry: POEntry | null;
  onConfirmEntries: (indices: number[]) => Promise<void>;
  onNavigatePrev?: () => void;
  onNavigateNext?: () => void;
  canNavigatePrev?: boolean;
  canNavigateNext?: boolean;
}

export const EditorPane = memo(function EditorPane({
  entry,
  onConfirmEntries,
  onNavigatePrev,
  onNavigateNext,
  canNavigatePrev,
  canNavigateNext,
}: EditorPaneProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const entryIndex = useTranslationStore((state) =>
    entry ? (state.entryIndexMap.get(entry) ?? -1) : -1
  );
  const revision = useTranslationStore((state) => state.documentRevision);
  const document = useTranslationStore((state) => state.document);

  const identity = `${revision}:${entryIndex}:${entry?.msgctxt}:${entry?.msgid}:${entry?.line_start}`;
  const [pluralSelection, setPluralSelection] = useState({ identity, index: 0 });
  const pluralIndex = pluralSelection.identity === identity ? pluralSelection.index : 0;
  const savedTranslation = entry?.msgid_plural
    ? (entry.msgstr_plural[pluralIndex] ?? '')
    : (entry?.msgstr ?? '');
  const {
    translation,
    setTranslation: handleTranslationChange,
    hasUnsavedChanges,
    cancel,
  } = useEditorState(entryIndex, entry?.msgid_plural ? pluralIndex : null, savedTranslation);
  const editorKey = `${identity}:${pluralIndex}`;
  const { suggestion, detectDifference, addTerm, dismissTerm } = useTermDetection(
    entry,
    hasUnsavedChanges
  );
  const { matches, targetRef, rememberSelection, getCorrection, applyCorrection } = useEditorTerms({
    entry,
    editorKey,
    metadata: document?.metadata,
    pluralIndex,
    translation,
    onChange: handleTranslationChange,
  });
  const [saving, setSaving] = useState(false);
  const canConfirm = hasUnsavedChanges || (!!translation.trim() && !!entry?.needsReview);
  const source = entry?.msgid ?? '';
  const pluralSource = entry?.msgid_plural;
  const qaIssues = useMemo(
    () =>
      pluralSource
        ? checkPluralTranslationQa(source, pluralSource, translation)
        : checkTranslationQa(source, translation),
    [source, pluralSource, translation]
  );

  const handleSaveTranslation = useCallback(async () => {
    if (!entry || entryIndex < 0 || saving) return;
    setSaving(true);
    try {
      await onConfirmEntries([entryIndex]);
      if (useTranslationStore.getState().documentRevision !== revision) return;
      message.success(t('messages.translationSaved'));
      announceToScreenReader(t('messages.translationSaved'), 'polite');
      detectDifference(entry, entryIndex, translation);
    } catch (error) {
      log.logError(error, 'Confirm translation failed');
      message.error(t('document.confirmFailed', { error: String(error) }));
    } finally {
      setSaving(false);
    }
  }, [entry, entryIndex, saving, onConfirmEntries, revision, translation, t, detectDifference]);

  const handleCancel = useCallback(() => {
    cancel();
    message.info(t('messages.editCancelled'));
  }, [cancel, t]);

  const handleCopyOriginal = useCallback(() => {
    if (entry?.msgid) {
      navigator.clipboard.writeText(entry.msgid);
      message.success(t('messages.originalCopied'));
    }
  }, [entry]);

  // 快捷键支持
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (shouldIgnoreBackgroundShortcut(e)) return;
      const target = e.target instanceof HTMLElement ? e.target : null;
      const isEditor = !!target?.closest('#main-editor');
      const canNavigate = isEditor || target === window.document.body;
      // Ctrl+Enter: 保存
      if (isEditor && (e.ctrlKey || e.metaKey) && e.key === 'Enter' && canConfirm) {
        e.preventDefault();
        handleSaveTranslation();
      }
      // Esc: 取消
      if (isEditor && e.key === 'Escape' && hasUnsavedChanges) {
        e.preventDefault();
        handleCancel();
      }
      // Ctrl+↑: 上一项
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        canNavigate &&
        e.key === 'ArrowUp' &&
        onNavigatePrev
      ) {
        e.preventDefault();
        onNavigatePrev();
      }
      // Ctrl+↓: 下一项
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        canNavigate &&
        e.key === 'ArrowDown' &&
        onNavigateNext
      ) {
        e.preventDefault();
        onNavigateNext();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    canConfirm,
    hasUnsavedChanges,
    handleSaveTranslation,
    handleCancel,
    onNavigatePrev,
    onNavigateNext,
  ]);

  if (!entry) {
    return (
      <div className={styles.emptyContainer}>
        <EmptyState
          type="default"
          title={t('emptyState.title.selectEntry')}
          description={t('emptyState.description.selectEntry')}
          showShortcuts
          shortcuts={[
            { key: 'Ctrl + O', description: t('emptyState.shortcuts.openFile') },
            { key: 'Ctrl + S', description: t('emptyState.shortcuts.saveFile') },
            { key: 'Ctrl + Enter', description: t('emptyState.shortcuts.saveTranslation') },
            { key: 'Esc', description: t('emptyState.shortcuts.cancelEdit') },
          ]}
        />
      </div>
    );
  }

  const saveStatusId = 'save-status';

  return (
    <div
      className={styles.container}
      role="region"
      aria-label={t('workspace.editor.region')}
      id="main-editor"
    >
      {/* 工具栏 */}
      <EditorToolbar
        entryNumber={entryIndex + 1}
        hasUnsavedChanges={hasUnsavedChanges}
        canConfirm={canConfirm}
        saving={saving}
        onSave={handleSaveTranslation}
        onCancel={handleCancel}
        onCopyOriginal={handleCopyOriginal}
        onNavigatePrev={onNavigatePrev}
        onNavigateNext={onNavigateNext}
        canNavigatePrev={canNavigatePrev}
        canNavigateNext={canNavigateNext}
      />

      {entry.msgid_plural && (
        <div className={styles.pluralPanel}>
          <div className={styles.pluralControls}>
            <Select
              size="small"
              aria-label={t('editor.pluralForm', { index: pluralIndex })}
              value={pluralIndex}
              onChange={(index: number) => setPluralSelection({ identity, index })}
              options={Array.from(
                { length: pluralCount(entry, document?.metadata ?? {}) },
                (_, index) => ({
                  value: index,
                  label: t('editor.pluralForm', { index }),
                })
              )}
            />
            <span className={styles.pluralRule}>
              {t('editor.pluralRule')}: {document?.metadata['Plural-Forms'] ?? ''}
            </span>
          </div>
          <div className={styles.pluralSource}>
            <EditorTermText
              key={editorKey}
              text={entry.msgid_plural}
              matches={matches.plural}
              getCorrection={getCorrection}
              applyCorrection={applyCorrection}
            />
          </div>
        </div>
      )}

      {/* 双栏编辑区域 */}
      <div className={styles.splitView} role="form" aria-label={t('workspace.editor.form')}>
        {/* 原文区域 */}
        <SourceSection
          key={editorKey}
          entry={entry}
          terms={{ matches: matches.singular, getCorrection, applyCorrection }}
        />

        {/* 译文区域 */}
        <TargetSection
          entry={entry}
          translation={translation}
          onTranslationChange={handleTranslationChange}
          hasUnsavedChanges={hasUnsavedChanges}
          saveStatusId={saveStatusId}
          textareaRef={targetRef}
          onSelectionChange={rememberSelection}
        />
      </div>

      <EditorAssist
        key={editorKey}
        source={pluralSource || source}
        alternateSource={pluralSource ? source : undefined}
        currentTarget={translation}
        context={
          pluralSource
            ? JSON.stringify({
                context: entry.msgctxt,
                targetPluralForm: pluralIndex,
                pluralRule: document?.metadata['Plural-Forms'],
              })
            : entry.msgctxt || null
        }
        comment={entry.comments.join('\n') || null}
        matches={pluralSource ? [...matches.singular, ...matches.plural] : matches.singular}
        qaIssues={qaIssues}
        onAdopt={(suggestion) => {
          handleTranslationChange(suggestion);
          targetRef.current?.focus({ preventScroll: true });
        }}
      />
      <EditorPaneQaNotice issues={qaIssues} />
      {suggestion && (
        <section className={styles.termSuggestion} aria-label={t('termConfirm.title')}>
          <div role="status">
            <strong>{t('termConfirm.title')}</strong>{' '}
            {t('termConfirm.comparison', {
              source: suggestion.source,
              ai: suggestion.aiTranslation,
              user: suggestion.userTranslation,
            })}
          </div>
          <div className={styles.assistActions}>
            <Button
              size="small"
              onClick={() => {
                void addTerm();
                targetRef.current?.focus({ preventScroll: true });
              }}
            >
              {t('termConfirm.addToLibrary')}
            </Button>
            <Button
              type="text"
              size="small"
              onClick={() => {
                dismissTerm();
                targetRef.current?.focus({ preventScroll: true });
              }}
            >
              {t('editor.assist.ignore')}
            </Button>
          </div>
        </section>
      )}

      {/* 状态栏 */}
      <StatusBar
        lineNumber={entry.line_start}
        charCount={translation.length}
        status={
          translation
            ? entry.needsReview || hasUnsavedChanges
              ? 'needsReview'
              : 'translated'
            : 'untranslated'
        }
      />
    </div>
  );
});
