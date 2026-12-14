import { act, renderHook } from '@testing-library/react';
import { useTranslationResults } from '../../hooks/useTranslationResults';
import i18n from '../../i18n/config';
import { useTranslationStore, editorDraftKey } from '../../store/useTranslationStore';
import { TestProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';
import { translationSlots } from '../../utils/poDocument';

const confirm = vi.hoisted(() => vi.fn());
vi.mock('../../services/documentActions', () => ({ confirmDocumentEntries: confirm }));

function entry(key: string, line: number, msgstr = ''): POEntry {
  return {
    comments: ['Key:\t' + key, 'SourceLocation:\tSource/UI.cpp(' + line + ')'],
    msgctxt: 'HUD,' + key,
    msgid: 'Open ' + key.toLowerCase(),
    msgstr,
    line_start: line,
    translator_comments: '',
    msgid_plural: null,
    msgstr_plural: [],
    obsolete: false,
    flags: [],
    occurrences: [],
    previous_msgid: null,
    previous_msgid_plural: null,
    previous_msgctxt: null,
  };
}

it('keeps a moved UE memory result under review without overwriting saved text or newer drafts', () => {
  const store = useTranslationStore.getState;
  const entries = [entry('Inventory', 20), entry('Chest', 21, '人工译文'), entry('Map', 22)];
  const metadata = { Language: 'zh-Hans' };
  store().setDocument({ header: null, metadata, metadata_is_fuzzy: false, entries }, 'changed.po');
  const slots = translationSlots(store().entries, [0, 1, 2], metadata);
  expect(slots.map((slot) => slot.entryIndex)).toEqual([0, 2]);
  expect(JSON.parse(slots[0].input.context ?? '')).toEqual([
    'HUD,Inventory',
    ['Key:\tInventory', 'SourceLocation:\tSource/UI.cpp(20)'],
  ]);

  const { result } = renderHook(() => useTranslationResults({ t: i18n.t, logError: vi.fn() }), {
    wrapper: TestProviders,
  });
  const run = result.current.beginResultHandling(store(), () => true);
  act(() => {
    store().setDraft(2, null, '人工正在编辑');
    run.applyItems(slots, [
      { index: 0, source: 'tm', translation: '打开背包' },
      { index: 1, source: 'tm', translation: '打开地图' },
    ]);
  });

  expect(store().entries[0]).toMatchObject({
    msgstr: '打开背包',
    needsReview: true,
    translationSource: 'tm',
    flags: ['fuzzy'],
  });
  expect(store().entries[1].msgstr).toBe('人工译文');
  expect(store().entries[2].msgstr).toBe('');
  expect(store().drafts[editorDraftKey(2, null)].value).toBe('人工正在编辑');
  expect(confirm).not.toHaveBeenCalled();
});
