import { useRef, type RefObject } from 'react';
import type { App } from 'antd';
import type { TFunction } from 'i18next';
import { askUnsavedDocument } from '../components/UnsavedDocumentDialog';
import { dialogCommands, localizationFileCommands } from '../services/fileCommands';
import { useTranslationStore, selectDocumentDirty } from '../store/useTranslationStore';

interface DocumentPersistenceOptions {
  running: RefObject<boolean>;
  mounted: RefObject<boolean>;
  cancelAndWait: () => Promise<void>;
  setTranslating: (isTranslating: boolean) => void;
  confirmEntries: (indices: number[]) => Promise<void>;
  modal: ReturnType<typeof App.useApp>['modal'];
  message: ReturnType<typeof App.useApp>['message'];
  t: TFunction;
  logError: (error: unknown, context: string) => void;
}

export function useDocumentPersistence({
  running,
  mounted,
  cancelAndWait,
  setTranslating,
  confirmEntries,
  modal,
  message: msg,
  t,
  logError,
}: DocumentPersistenceOptions) {
  const saving = useRef(false);
  const exportedRevision = useRef<number | null>(null);
  const leavePrompt = useRef<Promise<boolean> | null>(null);
  const prepareLeave = useRef<() => Promise<boolean>>(async () => true);

  const persistFile = async (saveAs: boolean) => {
    if (running.current || saving.current) {
      msg.warning(t('messages.translatingCannotSave'));
      return false;
    }
    const state = useTranslationStore.getState();
    if (!state.document) {
      msg.warning(t('messages.noFileToSave'));
      return false;
    }
    saving.current = true;
    try {
      const format = state.document.format === 'po' ? undefined : state.document.format;
      const exporting = format && exportedRevision.current !== state.documentRevision;
      const path =
        saveAs || !state.currentFilePath || exporting
          ? await (format
              ? dialogCommands.saveFile(
                  format,
                  exporting
                    ? state.currentFilePath?.replace(
                        new RegExp(`\\.${format}$`, 'i'),
                        `.${state.targetLanguage}.${format}`
                      )
                    : (state.currentFilePath ?? undefined)
                )
              : dialogCommands.saveFile())
          : state.currentFilePath;
      if (!path || useTranslationStore.getState().documentRevision !== state.documentRevision)
        return false;
      const draftedIndices = [
        ...new Set(
          Object.values(useTranslationStore.getState().drafts).map((draft) => draft.entryIndex)
        ),
      ];
      if (draftedIndices.length) {
        try {
          await confirmEntries(draftedIndices);
        } catch (error) {
          // A library failure must not prevent preserving the document on disk.
          logError(error, 'Manual translation confirmation failed');
          msg.warning(t('document.memorySaveFailed'));
        }
      }
      // Include edits made while the memory transaction was pending; they stay under review.
      useTranslationStore.getState().commitDrafts();
      const snapshot = useTranslationStore.getState();
      if (snapshot.documentRevision !== state.documentRevision || !snapshot.document) return false;
      const persistedEntries = snapshot.entries.map(
        ({ needsReview: _review, translationSource: _source, justUpdated: _updated, ...entry }) =>
          entry
      );
      await localizationFileCommands.save(path, {
        ...snapshot.document,
        metadata: { ...snapshot.document.metadata, Language: snapshot.targetLanguage },
        entries: persistedEntries,
      });
      if (
        mounted.current &&
        useTranslationStore.getState().documentRevision === state.documentRevision
      ) {
        if (format) {
          exportedRevision.current = snapshot.documentRevision;
        }
        useTranslationStore
          .getState()
          .markSaved(snapshot.documentRevision, snapshot.contentRevision, path);
        msg.success(t('messages.saveSuccess'));
      }
      return true;
    } catch (error) {
      msg.error(t('errors.saveFailed', { error: String(error) }));
      return false;
    } finally {
      saving.current = false;
    }
  };

  prepareLeave.current = async () => {
    if (saving.current) return false;
    if (leavePrompt.current) return leavePrompt.current;
    leavePrompt.current = (async () => {
      if (running.current) {
        await cancelAndWait();
        running.current = false;
        setTranslating(false);
      }
      if (!selectDocumentDirty(useTranslationStore.getState())) return true;
      const choice = await askUnsavedDocument(modal);
      if (choice === 'cancel') return false;
      if (choice === 'discard') return true;
      return (await persistFile(false)) && !selectDocumentDirty(useTranslationStore.getState());
    })();
    try {
      return await leavePrompt.current;
    } finally {
      leavePrompt.current = null;
    }
  };

  return { persistFile, prepareLeave, saving };
}
