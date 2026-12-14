import { editorDraftKey, type EditorDraft } from '../store/useTranslationStore';
import type { POEntry, PODocument } from '../types/tauri';
import { currentTranslationTargets, isEntryTranslated } from './poDocument';
import { countEntryQaIssues } from './qaChecker';

export type DeliveryGroup = 'untranslated' | 'needsReview' | 'qa';
export interface DeliveryRow {
  index: number;
  entry: POEntry;
  issues?: number;
}

export function checkDelivery(
  entries: readonly POEntry[],
  metadata: PODocument['metadata'],
  drafts: Readonly<Record<string, EditorDraft>>
) {
  const groups: Record<DeliveryGroup, DeliveryRow[]> = {
    untranslated: [],
    needsReview: [],
    qa: [],
  };
  const edited = new Set(Object.values(drafts).map(({ entryIndex }) => entryIndex));
  let total = 0;
  entries.forEach((entry, index) => {
    if (!entry.msgid || entry.obsolete) return;
    total += 1;
    const draft = edited.has(index);
    const targets = draft
      ? currentTranslationTargets(
          entry,
          metadata,
          (slot) => drafts[editorDraftKey(index, slot)]?.value
        )
      : undefined;
    if (!isEntryTranslated(entry, metadata, targets)) {
      groups.untranslated.push({ index, entry });
    } else if (entry.needsReview || draft) {
      groups.needsReview.push({ index, entry });
    }
    // Quality is independent of progress: an already approved entry can still have a defect.
    const issues = countEntryQaIssues(entry, targets);
    if (issues > 0) groups.qa.push({ index, entry, issues });
  });
  return {
    groups,
    total,
    ready: total > 0 && Object.values(groups).every((group) => group.length === 0),
  };
}
