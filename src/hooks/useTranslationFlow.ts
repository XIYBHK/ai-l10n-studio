import { useEffect, useCallback, useRef, useState, startTransition } from 'react';
import { getCurrentWebviewWindow } from '@tauri-apps/api/webviewWindow';
import { App } from 'antd';
import { useTranslation } from 'react-i18next';
import { useChannelTranslation } from './useChannelTranslation';
import { useDocumentPersistence } from './useDocumentPersistence';
import { editorDraftKey, selectDocumentDirty } from '../store/useTranslationStore';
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
import { createTargetDocument, translationSlots, type TranslationSlot } from '../utils/poDocument';
import type { BatchFailure } from '../types/generated/BatchFailure';
import type { InterruptedTranslation } from '../types/translationRun';
import { canonicalTargetLanguage } from '../utils/translationMemory';
import { askCsvLanguage, askTargetDocument } from '../components/UnsavedDocumentDialog';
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
  const [isLoadingFile, setIsLoadingFile] = useState(false);
  const [interruptedRun, setInterruptedRun] = useState<InterruptedTranslation | null>(null);
  const activeLoad = useRef<symbol | null>(null);
  const activeTask = useRef<symbol | null>(null);
  const mounted = useRef(true);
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

  const finishTask = useCallback(
    (task: symbol) => {
      if (activeTask.current !== task) return;
      activeTask.current = null;
      setTranslating(false);
      setProgress(0);
    },
    [setTranslating, setProgress]
  );

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeLoad.current = null;
      if (activeTask.current) finishTask(activeTask.current);
    };
  }, [finishTask]);

  useEffect(
    () =>
      useTranslationStore.subscribe((state, previous) => {
        const task = activeTask.current;
        if (
          state.documentRevision !== previous.documentRevision ||
          state.targetLanguage !== previous.targetLanguage
        ) {
          setInterruptedRun(null);
          if (task) {
            reset();
            finishTask(task);
          }
        }
      }),
    [finishTask, reset]
  );

  const { persistFile, prepareLeave, saving } = useDocumentPersistence({
    mounted,
    activeTask,
    activeLoad,
    cancelAndWait: async () => {
      const task = activeTask.current;
      if (task) {
        await cancelAndWait();
        finishTask(task);
      }
    },
    confirmEntries,
    modal,
    message: msg,
    t,
    logError: log.logError,
  });

  const loadFile = useCallback(
    async (selectedPath?: string) => {
      if (!mounted.current || closing.current) return;
      const request = Symbol();
      activeLoad.current = request;
      setIsLoadingFile(true);
      const originalRevision = useTranslationStore.getState().documentRevision;
      const isCurrent = () =>
        activeLoad.current === request &&
        useTranslationStore.getState().documentRevision === originalRevision;
      let sample: string;
      let loadedRevision: number;
      try {
        const path = selectedPath ?? (await dialogCommands.openFile());
        if (!path || !isCurrent()) return;
        let approval = await prepareLeave.current();
        if (approval === null || !isCurrent()) return;
        const readDocument = async () => {
          const parsed = await localizationFileCommands.parse(path);
          if (!isCurrent()) return null;
          if (
            parsed.format === 'csv' &&
            !parsed.metadata.Language &&
            parsed.entries.some((entry) => entry.msgstr.trim())
          ) {
            const language = await askCsvLanguage(modal);
            if (!language || !isCurrent()) return null;
            return { ...parsed, metadata: { ...parsed.metadata, Language: language } };
          }
          return parsed;
        };
        let document = await readDocument();
        if (!document) return;
        while (
          isCurrent() &&
          approval.editRevision !== useTranslationStore.getState().editRevision
        ) {
          approval = await prepareLeave.current(true);
          if (approval === null || !isCurrent()) return;
          // The save destination can be the file being opened, including via a path alias.
          if (approval.saved) {
            document = await readDocument();
            if (!document) return;
          }
        }
        if (!isCurrent()) return;
        const loaded = document;
        startTransition(() => useTranslationStore.getState().setDocument(loaded, path));
        loadedRevision = useTranslationStore.getState().documentRevision;
        setProgress(0);
        resetSessionStats();
        const samples: string[] = [];
        for (const entry of document.entries) {
          if (!entry.obsolete && entry.msgid.trim()) samples.push(entry.msgid);
          if (samples.length === 5) break;
        }
        sample = samples.join(' ');
      } catch (error) {
        if (isCurrent()) throw error;
        return;
      } finally {
        if (activeLoad.current === request) {
          activeLoad.current = null;
          setIsLoadingFile(false);
        }
      }
      if (!sample) return;
      try {
        const language = await i18nCommands.detectLanguage(sample);
        if (!mounted.current || loadedRevision !== useTranslationStore.getState().documentRevision)
          return;
        useTranslationStore.getState().setSourceLanguage(language.code);
      } catch (error) {
        log.logError(error, 'Language detection failed');
      }
    },
    [modal, prepareLeave, resetSessionStats, setProgress]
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
      await loadFile();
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
        if (activeLoad.current) {
          activeLoad.current = null;
          setIsLoadingFile(false);
        }
        void prepareLeave
          .current()
          .then(async (proceed) => {
            if (!active || proceed === null) return;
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
      activeLoad.current ||
      closing.current ||
      !state.document ||
      canonicalTargetLanguage(language) === canonicalTargetLanguage(state.targetLanguage)
    )
      return;
    try {
      if (!(await askTargetDocument(modal)) || activeLoad.current || closing.current) return;
      if ((await prepareLeave.current()) === null || activeLoad.current || closing.current) return;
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
      current.setDocument(next, null);
      useTranslationStore.getState().setSourceLanguage(state.sourceLanguage);
      resetSessionStats();
    } catch (error) {
      msg.error(String(error));
    }
  };

  const executeTranslation = async (
    indices: number[],
    refine = false,
    resume?: InterruptedTranslation
  ) => {
    if (activeTask.current || activeLoad.current || saving.current || closing.current) return;
    const state = useTranslationStore.getState();
    if (
      resume &&
      (resume.revision !== state.documentRevision || resume.targetLanguage !== state.targetLanguage)
    ) {
      setInterruptedRun(null);
      return;
    }
    const task = Symbol();
    const results = beginResultHandling(
      state,
      () => mounted.current && activeTask.current === task
    );
    activeTask.current = task;
    let slots: TranslationSlot[] = [];
    const completed = new Set<number>();
    const recordInterruption = (reason?: string, failure?: BatchFailure, cancelled = false) => {
      if (!results.isCurrent() || !slots.length) return;
      const current = useTranslationStore.getState();
      setInterruptedRun({
        revision: state.documentRevision,
        targetLanguage: state.targetLanguage,
        refine,
        completed: completed.size,
        attempted: slots.length,
        cancelled,
        reason,
        failure,
        locations: (failure?.failed_indices ?? []).flatMap((index) => {
          const slot = slots[index];
          return slot
            ? [
                {
                  entryIndex: slot.entryIndex,
                  pluralIndex: slot.pluralIndex,
                  line: state.entries[slot.entryIndex].line_start,
                },
              ]
            : [];
        }),
        remaining: slots.flatMap(({ entryIndex, pluralIndex }, index) =>
          completed.has(index) || !results.isEntryCurrent(entryIndex)
            ? []
            : [{ entryIndex, pluralIndex, entryVersion: current.entryVersions[entryIndex] }]
        ),
      });
    };
    try {
      const drafted = new Set(Object.values(state.drafts).map((draft) => draft.entryIndex));
      const resumeKeys =
        resume &&
        new Set(
          resume.remaining.flatMap(({ entryIndex, pluralIndex, entryVersion }) =>
            state.entryVersions[entryIndex] === entryVersion
              ? [editorDraftKey(entryIndex, pluralIndex)]
              : []
          )
        );
      slots = translationSlots(
        state.entries,
        indices.filter((index) => !drafted.has(index)),
        state.document?.metadata ?? {},
        !refine
      );
      if (resumeKeys) {
        slots = slots.filter((slot) =>
          resumeKeys.has(editorDraftKey(slot.entryIndex, slot.pluralIndex))
        );
      }
      if (!slots.length) {
        if (resume) setInterruptedRun(null);
        msg.info(t(resume ? 'translationRun.nothingRemaining' : 'messages.allSelectedTranslated'));
        return;
      }
      setInterruptedRun(null);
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
          onItems: (items) => {
            for (const item of items) {
              if (slots[item.index]) completed.add(item.index);
            }
            results.applyItems(slots, items);
          },
          onProgress: (_processed, _total, percentage) => {
            if (results.isCurrent()) setProgress(percentage);
          },
          onStats: results.updateStats,
        },
        requests
      );
      if (result.failure) {
        recordInterruption(result.failure.reason, result.failure);
        if (results.isCurrent()) {
          void notificationManager.translationError(result.failure.reason);
        }
      } else if (result.cancelled) {
        if (completed.size < slots.length) recordInterruption(undefined, undefined, true);
      } else if (results.complete(slots, result)) {
        void notificationManager.translationComplete(
          slots.length,
          result.items.length,
          slots.length - result.items.length
        );
      }
    } catch (error) {
      if (results.isCurrent()) {
        if (slots.length) recordInterruption(String(error));
        else msg.error({ content: String(error), duration: 8 });
        void notificationManager.translationError(String(error));
      }
      log.logError(error, 'Translation failed');
    } finally {
      finishTask(task);
      results.refreshLearnedLibraries();
    }
  };

  const cancelTranslation = useCallback(() => {
    const task = activeTask.current;
    if (!task) return;
    void cancelBatchTranslation().catch((error) => {
      log.logError(error, 'Cancel translation failed');
      if (activeTask.current === task) msg.error(String(error));
    });
  }, [cancelBatchTranslation]);

  return {
    entries,
    installUpdate: async (install: () => Promise<void>) => {
      if (closing.current || activeLoad.current || activeTask.current || saving.current) {
        msg.warning(t('updates.busy'));
        return false;
      }
      closing.current = true;
      try {
        // A successful save must include the latest drafts. Never discard changes for an update.
        if (selectDocumentDirty(useTranslationStore.getState()) && !(await persistFile('save')))
          return false;
        if (!mounted.current || selectDocumentDirty(useTranslationStore.getState())) return false;
        await install();
        return true;
      } finally {
        closing.current = false;
      }
    },
    currentEntry,
    currentFilePath,
    isLoadingFile,
    isTranslating,
    progress,
    sourceLanguage,
    targetLanguage,
    openFile,
    saveFile: () => persistFile('save'),
    saveAsFile: () => persistFile('save-as'),
    saveDraftCopy: () => persistFile('draft-copy'),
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
    interruptedRun,
    dismissInterruptedRun: () => setInterruptedRun(null),
    resumeInterruptedRun: () =>
      interruptedRun
        ? executeTranslation(
            Array.from(new Set(interruptedRun.remaining.map(({ entryIndex }) => entryIndex))),
            interruptedRun.refine,
            interruptedRun
          )
        : Promise.resolve(),
    changeTargetLanguage,
    cancelTranslation,
  };
}
