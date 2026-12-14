import { act, renderHook } from '@testing-library/react';
import { TestProviders } from '../../test/renderWithProviders';
import { useTranslationFlow } from '../../hooks/useTranslationFlow';
import { useTranslationStore } from '../../store/useTranslationStore';
import { useSessionStore } from '../../store/useSessionStore';
import type { PODocument, POEntry, TranslationStats } from '../../types/tauri';
import type { TranslationCallbacks } from '../../hooks/useChannelTranslation';

const mocks = vi.hoisted(() => ({
  parse: vi.fn(),
  save: vi.fn(),
  snapshotDestination: vi.fn(async (path: string) => ({ path, digest: '' })),
  openFile: vi.fn(),
  saveFile: vi.fn(),
  translateBatch: vi.fn(),
  cancelTranslation: vi.fn(),
  cancelAndWait: vi.fn(),
  reset: vi.fn(),
  detectLanguage: vi.fn(),
  mutate: vi.fn(),
  askTargetDocument: vi.fn(),
  confirm: vi.fn(),
  onDragDropEvent: vi
    .fn<
      (
        handler: (event: { payload: { type: 'drop'; paths: string[] } }) => void
      ) => Promise<() => void>
    >()
    .mockImplementation(async () => vi.fn()),
}));
vi.mock('swr', async (importOriginal) => ({
  ...(await importOriginal<typeof import('swr')>()),
  useSWRConfig: () => ({ mutate: mocks.mutate }),
}));
vi.mock('../../services/fileCommands', async (original) => ({
  ...(await original<typeof import('../../services/fileCommands')>()),
  localizationFileCommands: {
    parse: mocks.parse,
    save: mocks.save,
    snapshotDestination: mocks.snapshotDestination,
  },
  dialogCommands: { openFile: mocks.openFile, saveFile: mocks.saveFile },
}));
vi.mock('../../hooks/useChannelTranslation', () => ({
  useChannelTranslation: () => ({
    translateBatch: mocks.translateBatch,
    cancelTranslation: mocks.cancelTranslation,
    cancelAndWait: mocks.cancelAndWait,
    reset: mocks.reset,
  }),
}));
vi.mock('../../services/translationCommands', () => ({
  i18nCommands: { detectLanguage: mocks.detectLanguage },
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    onDragDropEvent: mocks.onDragDropEvent,
    onCloseRequested: async () => vi.fn(),
    close: vi.fn(),
  }),
}));

function document(msgid: string): PODocument {
  const entry: POEntry = {
    comments: [],
    translator_comments: '',
    msgctxt: 'menu',
    msgid,
    msgstr: '',
    line_start: 3,
    msgid_plural: null,
    msgstr_plural: [],
    flags: [],
    occurrences: [],
    obsolete: false,
    previous_msgid: null,
    previous_msgid_plural: null,
    previous_msgctxt: null,
  };
  return {
    header: 'Header',
    metadata: { Language: 'fr', 'Plural-Forms': 'nplurals=2; plural=n>1;' },
    metadata_is_fuzzy: true,
    entries: [entry, { ...entry, msgid: 'Removed', obsolete: true }],
  };
}

describe('useTranslationFlow document boundaries', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTranslationStore.getState().reset();
    useSessionStore.getState().resetSessionStats();
    useSessionStore.getState().setTranslating(false);
    mocks.detectLanguage.mockResolvedValue({ code: 'en', display_name: 'English' });
    mocks.cancelTranslation.mockResolvedValue(undefined);
    mocks.cancelAndWait.mockResolvedValue(undefined);
    mocks.askTargetDocument.mockResolvedValue(true);
    mocks.confirm.mockReset().mockResolvedValue(0);
  });

  it('keeps draft keystrokes out of workspace renders for a 5,000-entry document', () => {
    const doc = document('Edit current');
    const entry = doc.entries[0];
    doc.entries = Array.from({ length: 5_000 }, (_, index) => ({
      ...entry,
      msgid: entry.msgid + index,
    }));
    useTranslationStore.getState().setDocument(doc, 'large.po');
    let renders = 0;
    renderHook(
      () => {
        renders++;
        return useTranslationFlow();
      },
      { wrapper: TestProviders }
    );
    const before = renders;
    for (let index = 1; index <= 12; index++) {
      act(() => useTranslationStore.getState().setDraft(0, null, 'x'.repeat(index)));
    }
    expect(renders - before).toBe(0);
    expect(Object.values(useTranslationStore.getState().drafts)[0].value).toBe('x'.repeat(12));
  });

  it('ignores a stale parse and saves the complete newer document', async () => {
    let resolveFirst!: (value: PODocument) => void;
    mocks.parse
      .mockImplementationOnce(
        () =>
          new Promise<PODocument>((resolve) => {
            resolveFirst = resolve;
          })
      )
      .mockResolvedValueOnce(document('New'));
    mocks.openFile.mockResolvedValueOnce('old.po').mockResolvedValueOnce('new.po');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let first!: Promise<void>;
    await act(async () => {
      first = result.current.openFile();
      await Promise.resolve();
    });
    await act(() => result.current.openFile());
    await act(async () => {
      resolveFirst(document('Old'));
      await first;
    });
    expect(result.current.currentFilePath).toBe('new.po');
    expect(result.current.entries[0].msgid).toBe('New');
    expect(result.current.targetLanguage).toBe('fr');
    await act(() => result.current.saveFile());
    expect(mocks.save).toHaveBeenCalledWith('new.po', document('New'), undefined);
  });

  it('maps plural slots in one update, counts cumulative stats once and isolates reopened files', async () => {
    const doc = document('File');
    doc.entries[0].msgid_plural = 'Files';
    doc.entries[0].msgstr_plural = [];
    useTranslationStore.getState().setDocument(doc, 'same.po');
    let callbacks!: TranslationCallbacks;
    let finish!: (value: { stats: TranslationStats }) => void;
    mocks.translateBatch.mockImplementation((_inputs, _language, cb) => {
      callbacks = cb;
      return new Promise<{ stats: TranslationStats }>((resolve) => {
        finish = resolve;
      });
    });
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let completion!: Promise<void>;
    act(() => {
      completion = result.current.translateAll();
    });
    const stats: TranslationStats = {
      total: 2,
      tm_hits: 1,
      deduplicated: 0,
      ai_translated: 1,
      tm_learned: 1,
      token_stats: {
        input_tokens: 5,
        output_tokens: 2,
        total_tokens: 7,
        cost: 0.01,
        unpriced_requests: 0,
      },
    };
    const listener = vi.fn();
    const unsubscribe = useTranslationStore.subscribe(listener);
    act(() => {
      callbacks.onItems?.([
        { index: 0, translation: 'Fichier', source: 'tm' },
        { index: 1, translation: 'Fichiers', source: 'ai' },
      ]);
      callbacks.onStats?.(stats);
      callbacks.onStats?.(stats);
    });
    expect(listener).toHaveBeenCalledTimes(1);
    expect(result.current.entries[0].msgstr_plural).toEqual(['Fichier', 'Fichiers']);
    const update = useTranslationStore.getState().acceptedTranslationUpdate;
    expect(update?.indices).toEqual([0]);
    act(() => {
      callbacks.onItems?.([{ index: 0, translation: 'Fichier', source: 'ai' }]);
    });
    expect(useTranslationStore.getState().acceptedTranslationUpdate).toBe(update);
    expect(useSessionStore.getState().sessionStats).toEqual(stats);
    expect(mocks.translateBatch.mock.calls[0][0]).toHaveLength(2);
    mocks.openFile.mockResolvedValue('same.po');
    mocks.parse.mockResolvedValue(document('Reopened'));
    await act(() => result.current.openFile());
    await act(async () => {
      callbacks.onItems?.([{ index: 0, translation: 'Late', source: 'ai' }]);
      callbacks.onStats?.(stats);
      finish({ stats });
      await completion;
    });
    expect(result.current.entries[0].msgstr).toBe('');
    expect(result.current.entries[0].msgid).toBe('Reopened');
    expect(useTranslationStore.getState().acceptedTranslationUpdate).toBeNull();
    expect(useSessionStore.getState().sessionStats.total).toBe(0);
    expect(result.current.isTranslating).toBe(false);
    unsubscribe();
  });

  it('accounts for contextual refinement using its generated result statistics', async () => {
    const doc = document('File');
    doc.entries[0].comments = ['Toolbar label'];
    useTranslationStore.getState().setDocument(doc, 'refine.po');
    useTranslationStore.getState().updateEntry(0, { needsReview: true, msgstr: 'Old translation' });
    const stats: TranslationStats = {
      total: 1,
      tm_hits: 0,
      deduplicated: 0,
      ai_translated: 1,
      tm_learned: 1,
      token_stats: {
        input_tokens: 4,
        output_tokens: 2,
        total_tokens: 6,
        cost: 0.01,
        unpriced_requests: 0,
      },
    };
    mocks.translateBatch.mockImplementation(async (_inputs, _language, callbacks) => {
      callbacks.onItems([{ index: 0, translation: 'Fichier', source: 'ai' }]);
      callbacks.onStats(stats);
      return { task_id: 'task-1', items: [], cancelled: false, stats };
    });
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(() => result.current.handleContextualRefine([0]));
    expect(result.current.entries[0].msgstr).toBe('Fichier');
    expect(useSessionStore.getState().sessionStats).toEqual(stats);
    expect(mocks.translateBatch.mock.calls[0][3][0]).toMatchObject({
      msgctxt: 'menu',
      comment: 'Toolbar label',
      context: JSON.stringify(['menu', ['Toolbar label']]),
    });
    expect(mocks.mutate).toHaveBeenCalledWith('translation_memory');
    expect(mocks.mutate).toHaveBeenCalledWith('term_library');
  });

  it.each([false, true])(
    'resumes only unresolved and unchanged slots after an interruption (refine=%s)',
    async (refine) => {
      const doc = document('First');
      const entry = doc.entries[0];
      doc.entries = ['First', 'Second', 'Third'].map((msgid, index) => ({
        ...entry,
        msgid,
        line_start: 10 + index,
        msgstr: refine ? 'Old ' + msgid : '',
        flags: refine ? ['fuzzy'] : [],
      }));
      useTranslationStore.getState().setDocument(doc, 'retry.po');
      const stats: TranslationStats = {
        total: 3,
        ai_translated: 1,
        tm_hits: 0,
        deduplicated: 0,
        tm_learned: 0,
        token_stats: {
          input_tokens: 1,
          output_tokens: 1,
          total_tokens: 2,
          cost: 0,
          unpriced_requests: 0,
        },
      };
      mocks.translateBatch
        .mockReset()
        .mockImplementationOnce(async (_inputs, _language, callbacks: TranslationCallbacks) => {
          const item = { index: 0, translation: 'Premier', source: 'ai' } as const;
          callbacks.onItems?.([item]);
          callbacks.onStats?.(stats);
          return {
            task_id: 1,
            items: [item],
            cancelled: false,
            stats,
            failure: {
              reason: 'Incomplete answer',
              batch_start: 1,
              batch_end: 2,
              failed_indices: [1],
            },
          };
        })
        .mockImplementationOnce(async (inputs, _language, callbacks: TranslationCallbacks) => {
          const items = inputs.map((_: unknown, index: number) => ({
            index,
            translation: 'Repris',
            source: 'ai',
          }));
          callbacks.onItems?.(items);
          return { task_id: 2, items, cancelled: false, stats: { ...stats, total: items.length } };
        });
      const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
      await act(() =>
        refine ? result.current.handleContextualRefine([0, 1, 2]) : result.current.translateAll()
      );
      expect(mocks.translateBatch).toHaveBeenCalledTimes(1);
      expect(result.current.interruptedRun).toMatchObject({
        refine,
        completed: 1,
        attempted: 3,
        locations: [{ entryIndex: 1, pluralIndex: null, line: 11 }],
      });
      expect(result.current.entries.map((item) => item.msgstr)).toEqual(
        refine ? ['Premier', 'Old Second', 'Old Third'] : ['Premier', '', '']
      );
      if (refine) {
        act(() => useTranslationStore.getState().setDraft(2, null, 'Human draft'));
      }
      await act(() => result.current.resumeInterruptedRun());
      expect(
        mocks.translateBatch.mock.calls[1][0].map((item: { text: string }) => item.text)
      ).toEqual(refine ? ['Second'] : ['Second', 'Third']);
      expect(result.current.entries[0].msgstr).toBe('Premier');
      expect(result.current.entries[1].msgstr).toBe('Repris');
      expect(result.current.interruptedRun).toBeNull();
      if (refine) {
        expect(mocks.translateBatch.mock.calls[1][3]).toHaveLength(1);
        expect(useTranslationStore.getState().drafts['2:singular']?.value).toBe('Human draft');
      }
    }
  );

  it('clears the recovery action and rejects old outcomes after replacing the document', async () => {
    const first = document('First');
    useTranslationStore.getState().setDocument(first, 'first.po');
    mocks.translateBatch.mockReset().mockRejectedValueOnce(new Error('Connection interrupted'));
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(() => result.current.translateAll());
    expect(result.current.interruptedRun).toMatchObject({
      completed: 0,
      attempted: 1,
      locations: [],
      remaining: [{ entryIndex: 0 }],
    });
    const resumeOldRun = result.current.resumeInterruptedRun;
    act(() => useTranslationStore.getState().setDocument(document('Other'), 'other.po'));
    expect(result.current.interruptedRun).toBeNull();
    await act(() => resumeOldRun());
    expect(mocks.translateBatch).toHaveBeenCalledTimes(1);
    expect(result.current.entries[0].msgid).toBe('Other');
  });

  it('creates a fresh Japanese target document with one plural slot and no old translations', async () => {
    const doc = document('File');
    doc.entries[0].msgid_plural = 'Files';
    doc.entries[0].msgstr = 'Ancienne';
    doc.entries[0].msgstr_plural = ['Ancienne', 'Anciennes'];
    useTranslationStore.getState().setDocument(doc, 'source.po');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });

    await act(async () => result.current.changeTargetLanguage('ja'));

    expect(mocks.askTargetDocument).toHaveBeenCalledOnce();
    expect(result.current.currentFilePath).toBeNull();
    expect(result.current.targetLanguage).toBe('ja');
    expect(result.current.entries[0].msgstr).toBe('');
    expect(result.current.entries[0].msgstr_plural).toEqual(['']);
    expect(useTranslationStore.getState().document?.metadata).toMatchObject({
      Language: 'ja',
      'Plural-Forms': 'nplurals=1; plural=0;',
    });
  });

  it('keeps the JSON source tree for a new target language and uses the JSON save dialog', async () => {
    const original = document('Home');
    const formatMetadata = '{"nav":{"home":"Home"}}';
    const doc = {
      ...original,
      format: 'json' as const,
      formatMetadata,
      metadata: {},
      entries: [{ ...original.entries[0], msgctxt: 'nav.home' }],
    };
    useTranslationStore.getState().setDocument(doc, 'messages.json');
    useTranslationStore.getState().updateEntries([{ index: 0, updates: { msgstr: '主页' } }]);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    mocks.saveFile.mockResolvedValueOnce('new.json');
    mocks.save.mockResolvedValueOnce(undefined);

    await act(async () => result.current.changeTargetLanguage('ja'));

    expect(result.current.currentFilePath).toBeNull();
    expect(result.current.targetLanguage).toBe('ja');
    expect(result.current.entries[0]).toMatchObject({ msgid: 'Home', msgstr: '' });
    expect(useTranslationStore.getState().document?.metadata).toEqual({ Language: 'ja' });

    await act(async () => result.current.saveAsFile());
    expect(mocks.saveFile).toHaveBeenCalledWith('json', undefined);
    expect(mocks.save).toHaveBeenCalledWith(
      'new.json',
      {
        ...doc,
        metadata: { Language: 'ja' },
      },
      { path: 'new.json', digest: '' }
    );
  });

  it('exports JSON to a chosen path on first save and reuses it for later saves', async () => {
    const source = document('Home');
    const doc = {
      ...source,
      format: 'json' as const,
      formatMetadata: '{"home":"Home"}',
      entries: [{ ...source.entries[0], msgctxt: 'home' }],
    };
    useTranslationStore.getState().setDocument(doc, 'messages.JSON');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    mocks.saveFile.mockResolvedValueOnce(null).mockResolvedValueOnce('messages.fr.json');
    mocks.save.mockResolvedValue(undefined);

    await act(async () => result.current.saveFile());
    expect(mocks.save).not.toHaveBeenCalled();
    expect(result.current.currentFilePath).toBe('messages.JSON');

    await act(async () => result.current.saveFile());
    expect(mocks.saveFile).toHaveBeenLastCalledWith('json', 'messages.fr.json');
    expect(result.current.currentFilePath).toBe('messages.fr.json');
    await act(async () => result.current.saveFile());
    expect(mocks.saveFile).toHaveBeenCalledTimes(2);
    expect(mocks.save.mock.calls).toEqual([
      ['messages.fr.json', doc, { path: 'messages.fr.json', digest: '' }],
      ['messages.fr.json', doc, undefined],
    ]);
  });

  it('opens a dropped CSV and exports to a new path before reusing that destination', async () => {
    const source = document('Open');
    const formatMetadata = '{"headers":["key","source","target","speaker"]}';
    const doc = {
      ...source,
      format: 'csv' as const,
      formatMetadata,
      entries: [{ ...source.entries[0], msgstr: 'Ouvrir' }],
    };
    mocks.parse.mockResolvedValueOnce(doc);
    mocks.saveFile.mockResolvedValueOnce('story.fr.csv');
    mocks.save.mockResolvedValue(undefined);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });

    const drop = mocks.onDragDropEvent.mock.lastCall?.[0];
    expect(drop).toBeTypeOf('function');
    await act(async () =>
      drop?.({ payload: { type: 'drop', paths: ['readme.txt', 'story.CSV'] } })
    );
    expect(mocks.parse).toHaveBeenCalledExactlyOnceWith('story.CSV');
    expect(result.current.currentFilePath).toBe('story.CSV');

    await act(async () => result.current.saveFile());
    await act(async () => result.current.saveFile());
    expect(mocks.saveFile).toHaveBeenCalledExactlyOnceWith('csv', 'story.fr.csv');
    expect(mocks.save.mock.calls).toEqual([
      ['story.fr.csv', doc, { path: 'story.fr.csv', digest: '' }],
      ['story.fr.csv', doc, undefined],
    ]);

    await act(async () => result.current.changeTargetLanguage('ja'));
    expect(result.current.currentFilePath).toBeNull();
    expect(result.current.entries[0]).toMatchObject({ msgid: 'Open', msgstr: '', line_start: 3 });
    expect(useTranslationStore.getState().document?.formatMetadata).toBe(formatMetadata);
  });
});
vi.mock('../../services/documentActions', () => ({
  confirmDocumentEntries: mocks.confirm,
}));

describe('post-translation memory admission', () => {
  const stats: TranslationStats = {
    total: 1,
    tm_hits: 0,
    deduplicated: 0,
    ai_translated: 1,
    tm_learned: 0,
    token_stats: {
      input_tokens: 1,
      output_tokens: 1,
      total_tokens: 2,
      cost: 0,
      unpriced_requests: 1,
    },
  };
  function setup(cancelled = false, source: 'ai' | 'tm' = 'ai') {
    useTranslationStore.getState().reset();
    useSessionStore.getState().resetSessionStats();
    useSessionStore.getState().setTranslating(false);
    useTranslationStore.getState().setDocument(document('Open'), 'phrase.po');
    mocks.confirm.mockReset().mockResolvedValue(1);
    mocks.translateBatch.mockImplementation(async (_inputs, _language, callbacks) => {
      const items = [{ index: 0, translation: 'Ouvrir', source }];
      callbacks.onItems(items);
      callbacks.onStats(stats);
      return { task_id: 1, items, cancelled, stats };
    });
    return renderHook(useTranslationFlow, { wrapper: TestProviders });
  }
  it('offers AI phrases without learning until explicitly confirmed', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    expect(result.current.memoryCandidates).toMatchObject([
      { source: 'Open', translation: 'Ouvrir', language: 'fr', context: 'menu' },
    ]);
    expect(mocks.confirm).not.toHaveBeenCalled();
    await act(() => result.current.confirmMemoryCandidates([0]));
    expect(mocks.confirm).toHaveBeenCalledWith([0]);
    expect(result.current.memoryCandidates).toEqual([]);
    expect(useSessionStore.getState().sessionStats.tm_learned).toBe(1);
  });
  it.each([
    [true, 'ai'],
    [false, 'tm'],
  ] as const)('does not offer cancelled runs or TM hits (%s, %s)', async (cancelled, source) => {
    const { result } = setup(cancelled, source);
    await act(() => result.current.translateAll());
    expect(result.current.memoryCandidates).toEqual([]);
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(result.current.entries[0].needsReview).toBe(true);
  });
  it('cancels admission without confirming and removes it on a file switch', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    act(() => result.current.dismissMemoryCandidates());
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(result.current.entries[0].needsReview).toBe(true);
    useTranslationStore.getState().updateEntry(0, { msgstr: '' });
    await act(() => result.current.translateAll());
    act(() => useTranslationStore.getState().setDocument(document('New'), 'new.po'));
    expect(result.current.memoryCandidates).toEqual([]);
  });
  it('rejects a candidate changed while the review panel was visible', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    act(() => useTranslationStore.getState().updateEntry(0, { msgstr: 'Edited' }));
    await act(async () => {
      await expect(result.current.confirmMemoryCandidates([0])).rejects.toThrow();
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(result.current.entries[0].msgstr).toBe('Edited');
  });
  it('removes candidates immediately when a draft is edited without committing it', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    act(() => useTranslationStore.getState().setDraft(0, null, 'Manual draft'));
    expect(result.current.memoryCandidates).toEqual([]);
    expect(result.current.entries[0].msgstr).toBe('Ouvrir');
    expect(result.current.entries[0].needsReview).toBe(true);
    expect(mocks.confirm).not.toHaveBeenCalled();
  });
  it('leaves pending candidates alone when a different entry is edited or its draft is discarded', async () => {
    const { result } = setup();
    const doc = document('Open');
    doc.entries[1] = { ...doc.entries[0], msgid: 'Undo' };
    act(() => useTranslationStore.getState().setDocument(doc, 'queue.po'));
    await act(() => result.current.handleTranslateSelected([0]));
    const candidates = result.current.memoryCandidates;
    expect(candidates).toHaveLength(1);

    const state = useTranslationStore.getState();
    act(() => state.setDraft(1, null, 'A draft'));
    act(() => state.setDraft(1, null, 'A draft edit'));
    act(() => state.discardDraft(1, null));
    expect(result.current.memoryCandidates).toBe(candidates);
    act(() => state.setDraft(0, null, 'Manual translation'));
    expect(result.current.memoryCandidates).toEqual([]);
  });
  it('keeps unchecked candidates and merges later translations into the pending queue', async () => {
    const { result } = setup();
    const doc = document('Open');
    doc.entries = ['Open', 'Save', 'Close'].map((msgid) => ({ ...doc.entries[0], msgid }));
    act(() => useTranslationStore.getState().setDocument(doc, 'queue.po'));
    mocks.translateBatch.mockImplementation(async (inputs, _language, callbacks) => {
      const items = inputs.map((input: { text: string }, index: number) => ({
        index,
        translation: `${input.text} translated`,
        source: 'ai',
      }));
      callbacks.onItems(items);
      return { task_id: 1, items, cancelled: false, stats };
    });
    await act(() => result.current.handleTranslateSelected([0, 1]));
    expect(result.current.memoryCandidates.map((item) => item.entryIndex)).toEqual([0, 1]);
    await act(() => result.current.confirmMemoryCandidates([0]));
    expect(result.current.memoryCandidates.map((item) => item.entryIndex)).toEqual([1]);
    await act(() => result.current.handleTranslateSelected([2]));
    expect(result.current.memoryCandidates.map((item) => item.entryIndex)).toEqual([1, 2]);
    expect(mocks.confirm).toHaveBeenCalledWith([0]);
  });
  it('confirms a bulk selection in candidate order and rejects duplicate or stale selections', async () => {
    const { result } = setup();
    const doc = document('Action');
    doc.entries = Array.from({ length: 512 }, (_, index) => ({
      ...doc.entries[0],
      msgid: 'Action ' + index,
    }));
    act(() => useTranslationStore.getState().setDocument(doc, 'batch.po'));
    mocks.translateBatch.mockImplementation(async (inputs, _language, callbacks) => {
      const items = inputs.map((input: { text: string }, index: number) => ({
        index,
        translation: input.text + ' translated',
        source: 'ai',
      }));
      callbacks.onItems(items);
      return { task_id: 1, items, cancelled: false, stats };
    });
    await act(() => result.current.translateAll());
    const originalOrder = result.current.memoryCandidates.map((item) => item.entryIndex);
    expect(originalOrder).toHaveLength(512);
    const confirmBeforeEdit = result.current.confirmMemoryCandidates;
    act(() => useTranslationStore.getState().setDraft(1, null, 'New draft'));
    await act(async () => {
      await expect(confirmBeforeEdit([0, 1])).rejects.toThrow();
      await expect(confirmBeforeEdit([0, 0])).rejects.toThrow();
      await expect(confirmBeforeEdit([0, 512])).rejects.toThrow();
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    const even = originalOrder.filter((index) => index % 2 === 0);
    const requested = [...even].reverse();
    const linearLookup = vi.spyOn(requested, 'includes');
    await act(() => result.current.confirmMemoryCandidates(requested));
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(even);
    expect(linearLookup).not.toHaveBeenCalled();
    expect(result.current.memoryCandidates.map((item) => item.entryIndex)).toEqual(
      originalOrder.filter((index) => index > 1 && index % 2 === 1)
    );
  });

  it('retains a newer candidate for the same entry when an earlier confirmation finishes', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    const earlier = result.current.memoryCandidates[0];
    let finish!: (learned: number) => void;
    mocks.confirm.mockImplementationOnce(
      () => new Promise<number>((resolve) => (finish = resolve))
    );
    let confirming!: Promise<void>;
    act(() => {
      confirming = result.current.confirmMemoryCandidates([0]);
    });

    act(() => useTranslationStore.getState().updateEntry(0, { msgstr: '' }));
    await act(() => result.current.handleTranslateSelected([0]));
    const [newer] = result.current.memoryCandidates;
    expect(newer.entryIndex).toBe(earlier.entryIndex);
    expect(newer.entryVersion).toBeGreaterThan(earlier.entryVersion);
    await act(async () => {
      finish(1);
      await confirming;
    });
    expect(result.current.memoryCandidates).toEqual([newer]);
  });
  it('keeps candidates when memory persistence fails', async () => {
    const { result } = setup();
    await act(() => result.current.translateAll());
    mocks.confirm.mockRejectedValueOnce(new Error('write failed'));
    await act(async () => {
      await expect(result.current.confirmMemoryCandidates([0])).rejects.toThrow('write failed');
    });
    expect(result.current.memoryCandidates).toHaveLength(1);
    expect(result.current.entries[0].needsReview).toBe(true);
  });
});
vi.mock('../../components/UnsavedDocumentDialog', () => ({
  askUnsavedDocument: vi.fn().mockResolvedValue('discard'),
  askTargetDocument: mocks.askTargetDocument,
}));
