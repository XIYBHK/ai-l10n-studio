import { useCallback, useState } from 'react';
import { App } from 'antd';
import { useTranslation } from 'react-i18next';
import type { POEntry } from '../types/tauri';
import { shouldSuggestTerm } from '../utils/termAnalyzer';
import { termLibraryCommands } from '../services/termCommands';
import { useActiveAIConfig } from './useConfig';
import { useTermLibrary } from './useTermLibrary';
import { createModuleLogger } from '../utils/logger';
import { useTargetLanguage } from '../store';
import { editorDraftKey, useTranslationStore } from '../store/useTranslationStore';
import { translationSlots } from '../utils/poDocument';
import { canonicalTargetLanguage } from '../utils/translationMemory';

const log = createModuleLogger('useTermDetection');

type Suggestion = {
  confirmed: POEntry;
  term: Parameters<typeof termLibraryCommands.addTerm>[0];
};

export function useTermDetection(entry: POEntry | null, hasDraft: boolean) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { activeAIConfig } = useActiveAIConfig();
  const { termLibrary, refresh } = useTermLibrary();
  const language = useTargetLanguage();
  const [pending, setPending] = useState<Suggestion | null>(null);
  const suggestion =
    pending &&
    pending.confirmed === entry &&
    !hasDraft &&
    language === pending.term.language &&
    termLibrary?.revision === pending.term.expectedRevision
      ? pending.term
      : null;
  if (pending && !suggestion) setPending(null);

  const detectDifference = useCallback(
    (before: POEntry, index: number, userTranslation: string) => {
      const state = useTranslationStore.getState();
      const confirmed = state.currentEntry;
      // Only offer a rule for the same reviewed snapshot, never for a later draft.
      if (
        !termLibrary ||
        !confirmed ||
        state.currentIndex !== index ||
        state.targetLanguage !== language ||
        state.drafts[editorDraftKey(index, null)] ||
        confirmed.needsReview ||
        confirmed.msgstr !== userTranslation ||
        !shouldSuggestTerm(before, userTranslation)
      )
        return;

      const context =
        translationSlots([before], [0], state.document?.metadata ?? {}, false)[0]?.input.context ??
        null;
      const target = canonicalTargetLanguage(language);
      // Adding an existing rule would overwrite it, not just record another suggestion.
      if (
        termLibrary.terms.some(
          (term) =>
            term.source === before.msgid &&
            term.context === context &&
            canonicalTargetLanguage(term.language) === target
        )
      )
        return;
      setPending({
        confirmed,
        term: {
          source: before.msgid,
          aiTranslation: before.msgstr,
          userTranslation,
          context,
          language,
          expectedRevision: termLibrary.revision,
        },
      });
    },
    [language, termLibrary]
  );

  const dismissTerm = () => setPending(null);

  async function addTerm() {
    if (!suggestion) return;
    dismissTerm();
    try {
      await termLibraryCommands.addTerm(suggestion);
    } catch (error) {
      log.logError(error, '添加术语失败');
      message.error(
        t('errors.termAddFailed', {
          error: error instanceof Error ? error.message : t('errors.unknown'),
        })
      );
      return;
    }

    // Keep the next manual addition on a fresh revision even while a summary is pending.
    void refresh();
    const { context = null } = suggestion;
    try {
      if (
        activeAIConfig &&
        (await termLibraryCommands.shouldUpdateStyleSummary(language, context))
      ) {
        message.info(t('messages.generatingStyleSummary'), 1);
        await termLibraryCommands.generateStyleSummary(language, context);
        void refresh();
        message.success(t('messages.termAddedWithSummary'));
      } else {
        message.success(t('messages.termAdded'));
      }
    } catch (error) {
      log.logError(error, '风格总结更新失败');
      message.warning(t('termConfirm.summaryFailed'));
    }
  }

  return { suggestion, detectDifference, addTerm, dismissTerm };
}
