import { useRef, type RefObject } from 'react';
import type { App } from 'antd';
import type { TFunction } from 'i18next';
import { askUnsavedDocument } from '../components/UnsavedDocumentDialog';
import { dialogCommands, localizationFileCommands } from '../services/fileCommands';
import { useTranslationStore, selectDocumentDirty } from '../store/useTranslationStore';
import { getErrorMessage } from '../utils/formatters';

interface DocumentPersistenceOptions {
  activeTask: RefObject<symbol | null>;
  activeLoad: RefObject<symbol | null>;
  mounted: RefObject<boolean>;
  cancelAndWait: () => Promise<void>;
  confirmEntries: (indices: number[]) => Promise<void>;
  modal: ReturnType<typeof App.useApp>['modal'];
  message: ReturnType<typeof App.useApp>['message'];
  t: TFunction;
  logError: (error: unknown, context: string) => void;
}

interface LeaveApproval {
  editRevision: number;
  saved: boolean;
}

type SaveMode = 'save' | 'save-as' | 'draft-copy';

export function useDocumentPersistence({
  activeTask,
  activeLoad,
  mounted,
  cancelAndWait,
  confirmEntries,
  modal,
  message: msg,
  t,
  logError,
}: DocumentPersistenceOptions) {
  const saving = useRef(false);
  const exportedRevision = useRef<number | null>(null);
  // Permission applies to the edits that existed when the user made the decision.
  const leavePrompt = useRef<Promise<LeaveApproval | null> | null>(null);
  const prepareLeave = useRef<(forcePrompt?: boolean) => Promise<LeaveApproval | null>>(
    async () => null
  );

  const persistFile = async (mode: SaveMode) => {
    if (activeTask.current || saving.current) {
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
      const chooseDestination = mode !== 'save' || !state.currentFilePath || !!exporting;
      const path = chooseDestination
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
      const destinationBase =
        chooseDestination && path !== state.currentFilePath
          ? await localizationFileCommands.snapshotDestination(path)
          : undefined;
      if (useTranslationStore.getState().documentRevision !== state.documentRevision) return false;
      // A delivery draft must preserve its review flags and never teach the memory.
      const draftedIndices =
        mode === 'draft-copy'
          ? []
          : [
              ...new Set(
                // Saving a manual draft must not approve unreviewed sibling plural forms.
                Object.values(useTranslationStore.getState().drafts)
                  .filter((draft) => draft.pluralIndex === null)
                  .map((draft) => draft.entryIndex)
              ),
            ];
      if (draftedIndices.length) {
        try {
          await confirmEntries(draftedIndices);
        } catch (error) {
          // A library failure must not prevent preserving the document on disk.
          logError(error, 'Manual translation confirmation failed');
          msg.warning(t('document.memorySaveFailed', { error: getErrorMessage(error) }));
        }
      }
      // Include edits made while the memory transaction was pending; they stay under review.
      const current = useTranslationStore.getState();
      if (current.documentRevision !== state.documentRevision) return false;
      current.commitDrafts();
      const snapshot = useTranslationStore.getState();
      if (snapshot.documentRevision !== state.documentRevision || !snapshot.document) return false;
      const persistedEntries = snapshot.entries.map(
        ({ needsReview: _review, translationSource: _source, justUpdated: _updated, ...entry }) =>
          entry
      );
      const base = await localizationFileCommands.save(
        path,
        {
          ...snapshot.document,
          // Changing the target language already updates the PO header in createTargetDocument.
          metadata: format
            ? { ...snapshot.document.metadata, Language: snapshot.targetLanguage }
            : snapshot.document.metadata,
          entries: persistedEntries,
        },
        destinationBase
      );
      if (
        mounted.current &&
        useTranslationStore.getState().documentRevision === state.documentRevision
      ) {
        if (format) {
          exportedRevision.current = snapshot.documentRevision;
        }
        useTranslationStore
          .getState()
          .markSaved(snapshot.documentRevision, snapshot.contentRevision, path, base);
        msg.success(t('messages.saveSuccess'));
      }
      return true;
    } catch (error) {
      msg.error(
        String(error).includes('DOCUMENT_DISK_CONFLICT')
          ? t('document.diskConflict')
          : t('errors.saveFailed', { error: String(error) })
      );
      return false;
    } finally {
      saving.current = false;
    }
  };

  prepareLeave.current = async (forcePrompt = false) => {
    if (leavePrompt.current) return leavePrompt.current;
    if (saving.current) return null;
    leavePrompt.current = (async () => {
      if (activeTask.current) await cancelAndWait();
      const state = useTranslationStore.getState();
      if (!forcePrompt && !selectDocumentDirty(state))
        return { editRevision: state.editRevision, saved: false };
      const choice = await askUnsavedDocument(modal);
      if (
        choice === 'cancel' ||
        useTranslationStore.getState().documentRevision !== state.documentRevision
      )
        return null;
      if (
        choice === 'save' &&
        (!(await persistFile('save')) ||
          state.documentRevision !== useTranslationStore.getState().documentRevision ||
          selectDocumentDirty(useTranslationStore.getState()))
      )
        return null;
      return {
        editRevision: useTranslationStore.getState().editRevision,
        saved: choice === 'save',
      };
    })();
    try {
      return await leavePrompt.current;
    } finally {
      leavePrompt.current = null;
    }
  };

  return {
    persistFile: (mode: SaveMode) =>
      activeLoad.current ? Promise.resolve(false) : persistFile(mode),
    prepareLeave,
    saving,
  };
}
