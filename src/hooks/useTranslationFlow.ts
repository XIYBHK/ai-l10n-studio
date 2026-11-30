import { useEffect, useCallback, useRef, startTransition } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { App } from 'antd';
import { useTranslation } from 'react-i18next';
import { useChannelTranslation } from './useChannelTranslation';
import { useDocumentPersistence } from './useDocumentPersistence';
import { useTranslationResults } from './useTranslationResults';
import {
  useEntries,
  useCurrentEntry,
  useCurrentFilePath,
  useSourceLanguage,
  useTargetLanguage,
  useSetCurrentEntry,
  useUpdateEntry,
  useIsTranslating,
  useSetTranslating,
  useProgress,
  useSetProgress,
  useResetSessionStats,
  useTranslationStore,
} from '../store';
import {
  localizationFileCommands,
  localizationFormatForPath,
  dialogCommands,
} from '../services/fileCommands';
import { i18nCommands } from '../services/translationCommands';
import { createModuleLogger } from '../utils/logger';
import { createTargetDocument, translationSlots } from '../utils/poDocument';
import { canonicalTargetLanguage } from '../utils/translationMemory';
import { askTargetDocument } from '../components/UnsavedDocumentDialog';
import { notificationManager } from '../utils/notificationManager';

const log = createModuleLogger('useTranslationFlow');
const TRANSLATION_UPDATE_INTERVAL_MS = 120;

export function useTranslationFlow() {
  const { modal, message: msg } = App.useApp();
  const { t } = useTranslation();
  const entries = useEntries();
  const currentEntry = useCurrentEntry();
  const currentFilePath = useCurrentFilePath();
  const isTranslating = useIsTranslating();
  const sourceLanguage = useSourceLanguage();
  const targetLanguage = useTargetLanguage();
  const setCurrentEntry = useSetCurrentEntry();
  const updateEntry = useUpdateEntry();
  const setTranslating = useSetTranslating();
  const setProgress = useSetProgress();
  const progress = useProgress();
  const resetSessionStats = useResetSessionStats();
  const generation = useRef(0);
  const mounted = useRef(true);
  const running = useRef(false);
  const closing = useRef(false);
  const {
    translateBatch,
    cancelTranslation: cancelBatchTranslation,
    cancelAndWait,
    reset,
  } = useChannelTranslation();

  const {
    beginResultHandling,
    confirmEntries,
    memoryCandidates,
    confirmMemoryCandidates,
    dismissMemoryCandidates,
  } = useTranslationResults({ t, logError: log.logError });

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      generation.current++;
    };
  }, []);

  const { persistFile, prepareLeave, saving } = useDocumentPersistence({
    mounted,
    running,
    cancelAndWait,
    setTranslating,
    confirmEntries,
    modal,
    message: msg,
    t,
    logError: log.logError,
  });

  const loadFile = useCallback(
    async (path: string) => {
      if (!(await prepareLeave.current())) return;
      const request = ++generation.current;
      reset();
      running.current = false;
      setTranslating(false);
      setProgress(0);
      const document = await localizationFileCommands.parse(path);
      if (!mounted.current || request !== generation.current) return;
      startTransition(() => useTranslationStore.getState().setDocument(document, path));
      resetSessionStats();
      const samples: string[] = [];
      for (const entry of document.entries) {
        if (!entry.obsolete && entry.msgid.trim()) samples.push(entry.msgid);
        if (samples.length === 5) break;
      }
      const sample = samples.join(' ');
      if (!sample) return;
      try {
        const language = await i18nCommands.detectLanguage(sample);
        if (!mounted.current || request !== generation.current) return;
        useTranslationStore.getState().setSourceLanguage(language.code);
      } catch (error) {
        log.logError(error, 'Language detection failed');
      }
    },
    [prepareLeave, reset, resetSessionStats, setProgress, setTranslating]
  );

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const register = async () => {
      const cleanup = await getCurrentWebviewWindow().onDragDropEvent((event) => {
        if (!active || event.payload.type !== 'drop') return;
        const path = event.payload.paths.find(localizationFormatForPath);
        if (path)
          void loadFile(path).catch((error: unknown) => {
            if (active) msg.error(t('errors.importFailed', { error: String(error) }));
          });
      });
      if (active) unlisten = cleanup;
      else cleanup();
    };
    void register().catch((error) => log.logError(error, 'Drag/drop listener failed'));
    return () => {
      active = false;
      unlisten?.();
    };
  }, [loadFile, t]);

  const openFile = async () => {
    try {
      const path = await dialogCommands.openFile();
      if (mounted.current && path) await loadFile(path);
    } catch (error) {
      msg.error(t('errors.openFailed', { error: String(error) }));
    }
  };

  useEffect(() => {
    let active = true;
    let unlisten: (() => void) | undefined;
    const window = getCurrentWebviewWindow();
    void window
      .onCloseRequested((event) => {
        if (!active) return;
        event.preventDefault();
        if (closing.current) return;
        closing.current = true;
        void prepareLeave
          .current()
          .then(async (proceed) => {
            if (!active || !proceed) return;
            await window.destroy();
          })
          .catch((error) => {
            log.logError(error, 'Close window failed');
            msg.error(t('errors.closeFailed', { error: String(error) }));
          })
          .finally(() => {
            closing.current = false;
          });
      })
      .then((cleanup) => {
        if (active) unlisten = cleanup;
        else cleanup();
      })
      .catch((error) => log.logError(error, 'Close listener failed'));
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const changeTargetLanguage = async (language: string) => {
    const state = useTranslationStore.getState();
    if (
      !state.document ||
      canonicalTargetLanguage(language) === canonicalTargetLanguage(state.targetLanguage)
    )
      return;
    try {
      if (!(await askTargetDocument(modal)) || !(await prepareLeave.current())) return;
      const current = useTranslationStore.getState();
      if (current.documentRevision !== state.documentRevision || !current.document) return;
      const document = current.document;
      const next =
        document.format && document.format !== 'po'
          ? {
              ...document,
              entries:
                document.format === 'csv'
                  ? document.entries.map((entry) => ({ ...entry, msgstr: '' }))
                  : document.entries,
              metadata: {
                ...document.metadata,
                Language: canonicalTargetLanguage(language),
              },
            }
          : createTargetDocument(document, current.entries, language);
      generation.current++;
      reset();
      current.setDocument(next, null);
      useTranslationStore.getState().setSourceLanguage(state.sourceLanguage);
      resetSessionStats();
    } catch (error) {
      msg.error(String(error));
    }
  };

  const executeTranslation = async (indices: number[], refine = false) => {
    if (running.current || saving.current) return;
    const state = useTranslationStore.getState();
    const request = generation.current;
    const results = beginResultHandling(
      state,
      () => mounted.current && request === generation.current
    );
    try {
      const drafted = new Set(Object.values(state.drafts).map((draft) => draft.entryIndex));
      const slots = translationSlots(
        state.entries,
        indices.filter((index) => !drafted.has(index)),
        state.document?.metadata ?? {},
        !refine
      );
      if (!slots.length) {
        msg.info(t('messages.allSelectedTranslated'));
        return;
      }
      running.current = true;
      setTranslating(true);
      setProgress(0);
      const requests = refine
        ? slots.map((slot) => ({
            msgid: slot.input.text,
            context: slot.input.context,
            msgctxt: state.entries[slot.entryIndex].msgctxt,
            comment: state.entries[slot.entryIndex].comments.join('\n') || null,
            previousEntry: state.entries[slot.entryIndex - 1]?.msgstr ?? null,
            nextEntry: state.entries[slot.entryIndex + 1]?.msgstr ?? null,
          }))
        : undefined;
      const result = await translateBatch(
        slots.map((slot) => slot.input),
        state.targetLanguage,
        {
          updateIntervalMs: TRANSLATION_UPDATE_INTERVAL_MS,
          onItems: (items) => results.applyItems(slots, items),
          onProgress: (_processed, _total, percentage) => {
            if (results.isCurrent()) setProgress(percentage);
          },
          onStats: results.updateStats,
        },
        requests
      );
      if (results.complete(slots, result)) {
        void notificationManager.translationComplete(
          slots.length,
          result.items.length,
          slots.length - result.items.length
        );
      }
    } catch (error) {
      if (results.isCurrent()) {
        msg.error({ content: String(error), duration: 8 });
        void notificationManager.translationError(String(error));
      }
      log.logError(error, 'Translation failed');
    } finally {
      results.refreshLearnedLibraries();
      if (results.isCurrent()) {
        running.current = false;
        setTranslating(false);
      }
    }
  };

  const cancelTranslation = useCallback(() => {
    void cancelBatchTranslation().catch((error) => {
      log.logError(error, 'Cancel translation failed');
      msg.error(String(error));
    });
  }, [cancelBatchTranslation]);

  return {
    entries,
    currentEntry,
    currentFilePath,
    isTranslating,
    progress,
    sourceLanguage,
    targetLanguage,
    openFile,
    saveFile: () => persistFile(false),
    saveAsFile: () => persistFile(true),
    translateAll: () =>
      executeTranslation(useTranslationStore.getState().entries.map((_, index) => index)),
    handleTranslateSelected: (indices: number[]) => executeTranslation(indices),
    handleContextualRefine: (indices: number[]) =>
      executeTranslation(
        indices.filter((index) => useTranslationStore.getState().entries[index]?.needsReview),
        true
      ),
    handleEntrySelect: setCurrentEntry,
    handleEntryUpdate: updateEntry,
    confirmEntries,
    memoryCandidates,
    confirmMemoryCandidates,
    dismissMemoryCandidates,
    changeTargetLanguage,
    cancelTranslation,
  };
}
