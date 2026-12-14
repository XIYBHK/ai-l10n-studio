import { useCallback, useEffect, useState } from 'react';
import type { TFunction } from 'i18next';
import { useSWRConfig } from 'swr';
import { TRANSLATION_MEMORY_KEY } from './useTranslationMemory';
import { TERM_LIBRARY_KEY } from './useTermLibrary';
import {
  useTranslationStore,
  useUpdateCumulativeStatsAction,
  useUpdateSessionStats,
} from '../store';
import { confirmDocumentEntries } from '../services/documentActions';
import type { BatchResultWithTaskId } from '../types/generated/BatchResultWithTaskId';
import type { TranslationItem } from '../types/generated/TranslationItem';
import type { POEntry, TranslationStats } from '../types/tauri';
import { isMemoryCandidatePhrase, type MemoryCandidate } from '../utils/memoryAdmission';
import { statsDelta, withPluralTranslation, type TranslationSlot } from '../utils/poDocument';
import { canonicalTargetLanguage } from '../utils/translationMemory';

interface TranslationResultsOptions {
  t: TFunction;
  logError: (error: unknown, context: string) => void;
}

type TranslationDocumentSnapshot = Pick<
  ReturnType<typeof useTranslationStore.getState>,
  'documentRevision' | 'entryVersions' | 'targetLanguage'
>;

export function useTranslationResults({ t, logError }: TranslationResultsOptions) {
  const { mutate } = useSWRConfig();
  const [memoryAdmission, setMemoryAdmission] = useState<{
    revision: number;
    candidates: MemoryCandidate[];
  } | null>(null);
  const updateSessionStats = useUpdateSessionStats();
  const updateCumulativeStats = useUpdateCumulativeStatsAction();

  const confirmEntries = useCallback(
    async (indices: number[]) => {
      const learned = await confirmDocumentEntries(indices);
      if (learned) {
        const learningStats: TranslationStats = {
          total: 0,
          tm_hits: 0,
          deduplicated: 0,
          ai_translated: 0,
          tm_learned: learned,
          token_stats: {
            input_tokens: 0,
            output_tokens: 0,
            total_tokens: 0,
            cost: 0,
            unpriced_requests: 0,
          },
        };
        updateSessionStats(learningStats);
        updateCumulativeStats(learningStats);
        await mutate(TRANSLATION_MEMORY_KEY);
      }
    },
    [mutate, updateSessionStats, updateCumulativeStats]
  );

  useEffect(() => {
    if (!memoryAdmission) return;
    const candidateIndices = new Set(
      memoryAdmission.candidates.map(({ entryIndex }) => entryIndex)
    );
    const reconcile = (state: ReturnType<typeof useTranslationStore.getState>) => {
      if (memoryAdmission.revision !== state.documentRevision) {
        setMemoryAdmission((previous) => (previous === memoryAdmission ? null : previous));
        return;
      }
      const drafted = new Set(Object.values(state.drafts).map((draft) => draft.entryIndex));
      const candidates = memoryAdmission.candidates.filter(
        (candidate) =>
          state.entryVersions[candidate.entryIndex] === candidate.entryVersion &&
          state.entries[candidate.entryIndex]?.needsReview &&
          !drafted.has(candidate.entryIndex)
      );
      if (candidates.length === memoryAdmission.candidates.length) return;
      setMemoryAdmission((previous) =>
        previous === memoryAdmission
          ? candidates.length
            ? { ...memoryAdmission, candidates }
            : null
          : previous
      );
    };
    const unsubscribe = useTranslationStore.subscribe((state, previous) => {
      if (
        state.documentRevision === previous.documentRevision &&
        state.entries === previous.entries &&
        state.entryVersions !== previous.entryVersions &&
        state.drafts !== previous.drafts
      ) {
        // setDraft replaces one draft and bumps only that entry's version.
        const edited = Object.entries(state.drafts).find(
          ([key, draft]) => previous.drafts[key] !== draft
        );
        if (edited && !candidateIndices.has(edited[1].entryIndex)) return;
      }
      if (
        state.documentRevision !== previous.documentRevision ||
        state.entryVersions !== previous.entryVersions ||
        state.drafts !== previous.drafts
      )
        reconcile(state);
    });
    reconcile(useTranslationStore.getState());
    return unsubscribe;
  }, [memoryAdmission]);

  const confirmMemoryCandidates = async (indices: number[]) => {
    if (!memoryAdmission) {
      if (indices.length) throw new Error(t('memoryAdmission.changed'));
      return;
    }
    const { documentRevision, entryVersions, entries, drafts } = useTranslationStore.getState();
    const draftedIndices = new Set(Object.values(drafts).map((draft) => draft.entryIndex));
    const selectedIndices = new Set(indices);
    const valid = memoryAdmission.candidates.filter(
      (candidate) =>
        documentRevision === memoryAdmission.revision &&
        entryVersions[candidate.entryIndex] === candidate.entryVersion &&
        entries[candidate.entryIndex]?.needsReview &&
        !draftedIndices.has(candidate.entryIndex)
    );
    const selected = valid.filter((candidate) => selectedIndices.has(candidate.entryIndex));
    if (selected.length !== indices.length) {
      setMemoryAdmission(valid.length ? { ...memoryAdmission, candidates: valid } : null);
      throw new Error(t('memoryAdmission.changed'));
    }
    await confirmEntries(selected.map((candidate) => candidate.entryIndex));
    setMemoryAdmission((previous) => {
      if (!previous || previous.revision !== memoryAdmission.revision) return previous;
      const candidates = previous.candidates.filter(
        (candidate) =>
          !selectedIndices.has(candidate.entryIndex) ||
          entryVersions[candidate.entryIndex] !== candidate.entryVersion
      );
      return candidates.length ? { ...previous, candidates } : null;
    });
  };

  const beginResultHandling = (
    { documentRevision: revision, entryVersions, targetLanguage }: TranslationDocumentSnapshot,
    isRunCurrent: () => boolean
  ) => {
    const versions = [...entryVersions];
    const isCurrent = () =>
      isRunCurrent() && revision === useTranslationStore.getState().documentRevision;
    const isEntryCurrent = (index: number) =>
      useTranslationStore.getState().entryVersions[index] === versions[index];
    let previousStats: TranslationStats | null = null;
    let learned = false;
    const completed = new Map<number, TranslationItem>();

    const applyItems = (slots: TranslationSlot[], items: TranslationItem[]) => {
      if (!isCurrent()) return;
      const current = useTranslationStore.getState();
      const patches = new Map<number, Partial<POEntry>>();
      for (const item of items) {
        const slot = slots[item.index];
        if (!slot) continue;
        const entry = current.entries[slot.entryIndex];
        if (current.entryVersions[slot.entryIndex] !== versions[slot.entryIndex]) continue;
        completed.set(slot.entryIndex, item);
        const patch = patches.get(slot.entryIndex) ?? {};
        if (slot.pluralIndex === null) patch.msgstr = item.translation;
        else {
          patch.msgstr_plural = withPluralTranslation(
            patch.msgstr_plural ?? entry.msgstr_plural,
            slot.pluralIndex,
            item.translation
          );
        }
        patch.needsReview = true;
        patch.translationSource = item.source;
        patches.set(slot.entryIndex, patch);
      }
      if (!patches.size) return;
      current.updateEntries(
        Array.from(patches, ([index, updates]) => ({ index, updates })),
        revision,
        'translation'
      );
      for (const index of patches.keys())
        versions[index] = useTranslationStore.getState().entryVersions[index];
    };

    const updateStats = (stats: TranslationStats) => {
      learned ||= stats.tm_learned > 0;
      if (!isCurrent()) return;
      const delta = statsDelta(stats, previousStats);
      previousStats = stats;
      const { token_stats, ...counts } = delta;
      if (!Object.values(counts).some(Boolean) && !Object.values(token_stats).some(Boolean)) return;
      updateSessionStats(delta);
      updateCumulativeStats(delta);
    };

    const complete = (slots: TranslationSlot[], result: BatchResultWithTaskId) => {
      learned ||= result.stats.tm_learned > 0;
      if (!isCurrent() || result.cancelled) return false;
      const current = useTranslationStore.getState();
      const drafted = new Set(Object.values(current.drafts).map((draft) => draft.entryIndex));
      const candidates = slots.flatMap((slot): MemoryCandidate[] => {
        const entry = current.entries[slot.entryIndex];
        const item = completed.get(slot.entryIndex);
        if (
          slot.pluralIndex !== null ||
          !item ||
          item.source === 'tm' ||
          !entry.needsReview ||
          !entry.msgstr.trim() ||
          current.entryVersions[slot.entryIndex] !== versions[slot.entryIndex] ||
          drafted.has(slot.entryIndex) ||
          !isMemoryCandidatePhrase(entry.msgid)
        )
          return [];
        return [
          {
            entryIndex: slot.entryIndex,
            source: entry.msgid,
            translation: entry.msgstr,
            context: slot.input.context,
            language: canonicalTargetLanguage(targetLanguage),
            entryVersion: current.entryVersions[slot.entryIndex],
          },
        ];
      });
      if (candidates.length)
        setMemoryAdmission((previous) => {
          const pending = new Map<number, MemoryCandidate>();
          if (previous?.revision === revision) {
            for (const candidate of previous.candidates) {
              if (
                current.entryVersions[candidate.entryIndex] === candidate.entryVersion &&
                current.entries[candidate.entryIndex]?.needsReview
              )
                pending.set(candidate.entryIndex, candidate);
            }
          }
          for (const candidate of candidates) pending.set(candidate.entryIndex, candidate);
          return { revision, candidates: [...pending.values()] };
        });
      return true;
    };

    const refreshLearnedLibraries = () => {
      if (learned) {
        void Promise.all([mutate(TRANSLATION_MEMORY_KEY), mutate(TERM_LIBRARY_KEY)]).catch(
          (error) => logError(error, 'Translation cache refresh failed')
        );
      }
    };

    return {
      isCurrent,
      isEntryCurrent,
      applyItems,
      updateStats,
      complete,
      refreshLearnedLibraries,
    };
  };

  return {
    beginResultHandling,
    confirmEntries,
    memoryCandidates: memoryAdmission?.candidates ?? [],
    confirmMemoryCandidates,
    dismissMemoryCandidates: () => setMemoryAdmission(null),
  };
}
