import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { TextAreaRef } from 'antd/es/input/TextArea';
import { useTargetLanguage } from '../../store';
import { useTermLibrary } from '../../hooks/useTermLibrary';
import type { PODocument, POEntry } from '../../types/tauri';
import { translationSlots } from '../../utils/poDocument';
import {
  alignTermMatches,
  findSourceTerms,
  findTermRange,
  type TermMatch,
  type TermRange,
} from '../../utils/termMatcher';

type TargetSelection = TermRange & { key: string; value: string };
type FocusRequest = { key: string; value: string; caret: number };

export type TermCorrection = {
  kind: 'replaceOriginal' | 'replaceSelection' | 'insert';
  range: TermRange;
  text: string;
};

export function useEditorTerms({
  entry,
  editorKey,
  metadata,
  pluralIndex,
  translation,
  onChange,
}: {
  entry: POEntry | null;
  editorKey: string;
  metadata?: PODocument['metadata'];
  pluralIndex: number;
  translation: string;
  onChange: (value: string) => void;
}) {
  const targetLanguage = useTargetLanguage();
  const { termLibrary } = useTermLibrary({ enabled: !!entry });
  const targetRef = useRef<TextAreaRef>(null);
  const previousEditorKey = useRef(editorKey);
  const focusRequest = useRef<FocusRequest | null>(null);
  const [selection, setSelection] = useState<TargetSelection | null>(null);

  const sourceMatches = useMemo(() => {
    const terms = termLibrary?.terms ?? [];
    if (!entry || !terms.length) return { singular: [], plural: [] };
    let contextualKey: string | null | undefined;
    try {
      contextualKey = translationSlots([entry], [0], metadata ?? {}, false)[pluralIndex]?.input
        .context;
    } catch {
      // An incomplete plural rule does not prevent suggestions at the entry and language scope.
      contextualKey = null;
    }
    const contexts = [contextualKey, entry.msgctxt].filter(
      (value): value is string => typeof value === 'string' && value.length > 0
    );
    return {
      singular: findSourceTerms(entry.msgid, terms, targetLanguage, contexts),
      plural: findSourceTerms(entry.msgid_plural ?? '', terms, targetLanguage, contexts),
    };
  }, [entry, metadata, pluralIndex, termLibrary, targetLanguage]);
  const matches = useMemo(
    () => ({
      singular: alignTermMatches(sourceMatches.singular, translation),
      plural: alignTermMatches(sourceMatches.plural, translation),
    }),
    [sourceMatches, translation]
  );

  useLayoutEffect(() => {
    const textarea = targetRef.current?.resizableTextArea?.textArea;
    if (previousEditorKey.current !== editorKey) {
      previousEditorKey.current = editorKey;
      // The textarea stays focused during entry navigation, even when both translations are equal.
      textarea?.setSelectionRange(translation.length, translation.length);
    }
    const request = focusRequest.current;
    if (!request) return;
    focusRequest.current = null;
    if (!textarea || request.key !== editorKey || request.value !== translation) return;
    textarea.focus({ preventScroll: true });
    textarea.setSelectionRange(request.caret, request.caret);
  }, [editorKey, translation]);

  const rememberSelection = (textarea: HTMLTextAreaElement) => {
    const { selectionStart: start, selectionEnd: end, value } = textarea;
    setSelection((previous) =>
      previous?.key === editorKey &&
      previous.value === value &&
      previous.start === start &&
      previous.end === end
        ? previous
        : { key: editorKey, value, start, end }
    );
  };

  const getCorrection = (match: TermMatch): TermCorrection | null => {
    if (match.aligned) return null;
    const text = match.term.user_translation.trim();
    const original = findTermRange(translation, match.term.ai_translation);
    if (original) return { kind: 'replaceOriginal', range: original, text };
    if (selection?.key === editorKey && selection.value === translation) {
      const { start, end } = selection;
      return { kind: start < end ? 'replaceSelection' : 'insert', range: { start, end }, text };
    }
    const end = translation.length;
    return { kind: 'insert', range: { start: end, end }, text };
  };

  const applyCorrection = (match: TermMatch) => {
    const correction = getCorrection(match);
    if (!correction) return;
    const { range, text } = correction;
    const value = translation.slice(0, range.start) + text + translation.slice(range.end);
    focusRequest.current = { key: editorKey, value, caret: range.start + text.length };
    onChange(value);
  };

  return { matches, targetRef, rememberSelection, getCorrection, applyCorrection };
}
