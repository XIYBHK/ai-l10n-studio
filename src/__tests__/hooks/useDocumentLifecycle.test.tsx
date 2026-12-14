import { act, renderHook, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useTranslationFlow } from '../../hooks/useTranslationFlow';
import { useTranslationStore, selectDocumentDirty } from '../../store/useTranslationStore';
import { confirmDocumentEntries } from '../../services/documentActions';
import { EditorPane } from '../../components/EditorPane';
import { EntryList } from '../../components/EntryList';
import { renderWithProviders, TestProviders } from '../../test/renderWithProviders';
import type { PODocument, TranslationStats } from '../../types/tauri';
import type { TranslationCallbacks } from '../../hooks/useChannelTranslation';
import type { BatchResultWithTaskId } from '../../types/generated/BatchResultWithTaskId';

const mocks = vi.hoisted(() => ({
  parse: vi.fn(),
  save: vi.fn(),
  snapshotDestination: vi.fn(async (path: string) => ({ path, digest: '' })),
  open: vi.fn(),
  saveDialog: vi.fn(),
  translate: vi.fn(),
  cancel: vi.fn(),
  confirm: vi.fn(),
  mutate: vi.fn(),
  unsaved: vi.fn(),
  target: vi.fn(),
  csvLanguage: vi.fn(),
  destroy: vi.fn(),
  closeHandler: null as null | ((event: { preventDefault: () => void }) => void),
}));
vi.mock('swr', async (original) => ({
  ...(await original<typeof import('swr')>()),
  useSWRConfig: () => ({ mutate: mocks.mutate }),
}));
vi.mock('../../services/fileCommands', async (original) => ({
  ...(await original<typeof import('../../services/fileCommands')>()),
  localizationFileCommands: {
    parse: mocks.parse,
    save: mocks.save,
    snapshotDestination: mocks.snapshotDestination,
  },
  dialogCommands: { openFile: mocks.open, saveFile: mocks.saveDialog },
}));
vi.mock('../../services/termCommands', () => ({
  translationMemoryCommands: { confirm: mocks.confirm },
}));
vi.mock('../../services/translationCommands', () => ({
  i18nCommands: { detectLanguage: async () => ({ code: 'en' }) },
}));
vi.mock('../../hooks/useChannelTranslation', () => ({
  useChannelTranslation: () => ({
    translateBatch: mocks.translate,
    cancelTranslation: mocks.cancel,
    cancelAndWait: mocks.cancel,
    reset: vi.fn(),
  }),
}));
vi.mock('../../components/UnsavedDocumentDialog', () => ({
  askUnsavedDocument: mocks.unsaved,
  askTargetDocument: mocks.target,
  askCsvLanguage: mocks.csvLanguage,
}));
vi.mock('@tauri-apps/api/webviewWindow', () => ({
  getCurrentWebviewWindow: () => ({
    onDragDropEvent: async () => vi.fn(),
    destroy: mocks.destroy,
    onCloseRequested: async (handler: typeof mocks.closeHandler) => {
      mocks.closeHandler = handler;
      return vi.fn();
    },
  }),
}));
vi.mock('../../store/tauriStore', () => ({
  tauriStore: { updateCumulativeStats: async () => {} },
}));
vi.mock('../../utils/notificationManager', () => ({
  notificationManager: {
    translationComplete: vi.fn(),
    translationError: vi.fn(),
  },
}));
vi.mock('../../hooks/useConfig', () => ({ useActiveAIConfig: () => ({ activeAIConfig: null }) }));
vi.mock('../../hooks/useTermLibrary', () => ({
  TERM_LIBRARY_KEY: 'term_library',
  useTermLibrary: () => ({ refresh: vi.fn() }),
}));

function document(name = 'Open'): PODocument {
  return {
    header: null,
    metadata: { Language: 'fr', 'Plural-Forms': 'nplurals=2; plural=n>1;' },
    metadata_is_fuzzy: false,
    entries: [0, 1].map((index) => ({
      comments: [],
      translator_comments: '',
      msgctxt: 'menu',
      msgid: `${name} ${index}`,
      msgstr: '',
      line_start: index + 3,
      msgid_plural: null,
      msgstr_plural: [],
      flags: [],
      occurrences: [],
      obsolete: false,
      previous_msgid: null,
      previous_msgid_plural: null,
      previous_msgctxt: null,
    })),
  };
}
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
const batchResult: BatchResultWithTaskId = { task_id: 1, items: [], cancelled: true, stats };

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((onResolve, onReject) => {
    resolve = onResolve;
    reject = onReject;
  });
  return { promise, resolve, reject };
}

describe('document lifecycle regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useTranslationStore.getState().reset();
    useTranslationStore.getState().setDocument(document(), 'current.po');
    mocks.open.mockResolvedValue('next.po');
    mocks.parse.mockResolvedValue(document('Next'));
    mocks.save.mockResolvedValue(undefined);
    mocks.saveDialog.mockResolvedValue('output.po');
    mocks.confirm.mockImplementation(async (pairs: unknown[]) => pairs.length);
    mocks.unsaved.mockResolvedValue('cancel');
    mocks.target.mockResolvedValue(true);
    mocks.cancel.mockResolvedValue(undefined);
    mocks.destroy.mockReset().mockResolvedValue(undefined);
  });

  it('requires all drafts to reach disk before restarting for an update', async () => {
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    const install = vi.fn().mockResolvedValue(undefined);
    act(() => useTranslationStore.getState().setDraft(0, null, 'Pending translation'));
    mocks.save.mockRejectedValueOnce(new Error('disk full'));
    await act(async () => {
      expect(await result.current.installUpdate(install)).toBe(false);
    });
    expect(install).not.toHaveBeenCalled();
    await act(async () => {
      expect(await result.current.installUpdate(install)).toBe(true);
    });
    expect(mocks.save).toHaveBeenCalledTimes(2);
    expect(install).toHaveBeenCalledOnce();
  });

  it('does not cancel a running batch or exit for an update', async () => {
    const task = deferred<BatchResultWithTaskId>();
    mocks.translate.mockReturnValueOnce(task.promise);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    const install = vi.fn();
    let run!: Promise<void>;
    act(() => {
      run = result.current.translateAll();
    });
    await act(async () => {
      expect(await result.current.installUpdate(install)).toBe(false);
    });
    expect(mocks.cancel).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    task.resolve(batchResult);
    await act(() => run);
  });

  it('keeps CSV translations under the explicitly chosen language and respects cancel', async () => {
    const csv = document();
    csv.metadata = {};
    csv.entries[0].msgstr = 'Fichier';
    mocks.parse.mockResolvedValue({ ...csv, format: 'csv' });
    mocks.open.mockResolvedValue('data.csv');
    mocks.csvLanguage.mockResolvedValueOnce(null).mockResolvedValueOnce('fr');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(async () => result.current.openFile());
    expect(result.current.currentFilePath).toBe('current.po');
    await act(async () => result.current.openFile());
    expect(result.current.entries[0].msgstr).toBe('Fichier');
    expect(result.current.targetLanguage).toBe('fr');
    act(() => useTranslationStore.getState().setDraft(0, null, 'Le fichier'));
    await act(async () => result.current.saveFile());
    expect(mocks.confirm).toHaveBeenCalledWith([
      expect.objectContaining({ language: 'fr', translation: 'Le fichier' }),
    ]);
  });

  it('saves plural drafts under review, fills gaps and only learns on explicit approval', async () => {
    const po = document();
    po.metadata['Plural-Forms'] = 'nplurals=4; plural=n%4;';
    Object.assign(po.entries[0], {
      msgid_plural: 'Files',
      msgstr_plural: ['one', 'unreviewed'],
      flags: ['fuzzy'],
    });
    const store = useTranslationStore.getState;
    store().setDocument(po, 'partial.po');
    store().setDraft(0, 3, 'four');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(async () => result.current.saveFile());
    expect(mocks.save.mock.calls[0][1].entries[0]).toMatchObject({
      msgstr_plural: ['one', 'unreviewed', '', 'four'],
      flags: ['fuzzy'],
    });
    act(() => store().setDraft(0, 2, 'three'));
    await act(async () => result.current.saveFile());
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(store().entries[0].needsReview).toBe(true);
    await act(async () => result.current.confirmEntries([0]));
    expect(mocks.confirm.mock.calls[0][0]).toHaveLength(4);
    expect(store().entries[0].needsReview).toBe(false);
  });

  it.each(['', ' '])(
    'won’t confirm or learn a plural entry with an empty form (%j)',
    async (blank) => {
      const user = userEvent.setup();
      const po = document();
      po.metadata['Plural-Forms'] = 'nplurals=2; plural=n>1;';
      Object.assign(po.entries[0], {
        msgid: 'One file',
        msgid_plural: 'Files',
        msgstr_plural: ['', blank],
      });
      useTranslationStore.getState().setDocument(po, 'partial.po');
      const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
      function ConnectedEditor() {
        const entry = useTranslationStore((state) => state.entries[0]);
        return <EditorPane entry={entry} onConfirmEntries={result.current.confirmEntries} />;
      }
      renderWithProviders(<ConnectedEditor />);
      const editor = screen.getByRole('textbox', { name: '译文编辑' });
      await user.type(editor, 'Un fichier');
      await user.keyboard('{Control>}{Enter}{/Control}');
      expect(await screen.findByText(/请填写所有复数形式后再确认译文/)).toBeInTheDocument();
      expect(screen.queryByText('译文已确认，翻译文件需单独保存')).not.toBeInTheDocument();
      expect(mocks.confirm).not.toHaveBeenCalled();
      expect(useTranslationStore.getState().entries[0]).toMatchObject({
        msgstr_plural: ['Un fichier', blank],
        needsReview: true,
        flags: ['fuzzy'],
      });

      await act(async () => result.current.saveFile());
      expect(mocks.save.mock.calls[0][1].entries[0].flags).toContain('fuzzy');
      expect(mocks.confirm).not.toHaveBeenCalled();
      act(() => useTranslationStore.getState().setDraft(0, 1, 'Fichiers'));
      await act(async () => result.current.confirmEntries([0]));
      expect(mocks.confirm.mock.calls[0][0]).toEqual([
        expect.objectContaining({ translation: 'Un fichier' }),
        expect.objectContaining({ translation: 'Fichiers' }),
      ]);
      expect(useTranslationStore.getState().entries[0].needsReview).toBe(false);
    }
  );

  it('only advances the disk base on a successful write', async () => {
    const store = useTranslationStore.getState;
    const base = { path: 'copy.po', digest: 'saved' };
    mocks.save.mockResolvedValueOnce(base).mockRejectedValueOnce('DOCUMENT_DISK_CONFLICT');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(async () => result.current.saveAsFile());
    act(() => store().setDraft(0, null, 'new edit'));
    await act(async () => result.current.saveFile());
    expect(mocks.save.mock.calls[1][1].disk_base).toEqual(base);
    expect(selectDocumentDirty(store())).toBe(true);
    expect(store().entries[0].msgstr).toBe('new edit');
    expect(store().document?.disk_base).toEqual(base);
  });

  it('preserves unreviewed drafts in a delivery copy without changing normal Save As', async () => {
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    const store = useTranslationStore.getState;
    mocks.saveDialog.mockResolvedValueOnce('delivery-draft.po');
    act(() => store().setDraft(0, null, 'Draft for review'));
    await act(async () => {
      expect(await result.current.saveDraftCopy()).toBe(true);
    });
    expect(mocks.save.mock.calls[0][0]).toBe('delivery-draft.po');
    expect(mocks.save.mock.calls[0][1].entries[0]).toMatchObject({
      msgstr: 'Draft for review',
      flags: ['fuzzy'],
    });
    expect(mocks.confirm).not.toHaveBeenCalled();
    expect(store().entries[0].needsReview).toBe(true);
    expect(selectDocumentDirty(store())).toBe(false);

    act(() => store().setDraft(1, null, 'Confirmed by normal Save As'));
    await act(async () => {
      expect(await result.current.saveAsFile()).toBe(true);
    });
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith([
      {
        source: 'Open 1',
        translation: 'Confirmed by normal Save As',
        context: 'menu',
        language: 'fr',
      },
    ]);
    expect(mocks.save.mock.calls[1][0]).toBe('output.po');
    expect(mocks.save.mock.calls[1][1].entries[0].flags).toEqual(['fuzzy']);
    expect(mocks.save.mock.calls[1][1].entries[1].flags).toEqual([]);
  });

  it('saves text still focused in the real editor and retains drafts across entry navigation', async () => {
    const user = userEvent.setup();
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    const entry = useTranslationStore.getState().entries[0];
    const view = renderWithProviders(
      <EditorPane entry={entry} onConfirmEntries={result.current.confirmEntries} />
    );
    const input = screen.getByRole('textbox', { name: '译文编辑' });
    await user.type(input, 'Human draft');
    view.rerender(
      <EditorPane
        entry={useTranslationStore.getState().entries[1]}
        onConfirmEntries={result.current.confirmEntries}
      />
    );
    view.rerender(<EditorPane entry={entry} onConfirmEntries={result.current.confirmEntries} />);
    expect(screen.getByRole('textbox', { name: '译文编辑' })).toHaveValue('Human draft');
    await user.click(screen.getByRole('textbox', { name: '译文编辑' }));
    expect(screen.getByRole('textbox', { name: '译文编辑' })).toHaveFocus();
    await act(() => result.current.saveFile());
    expect(mocks.save.mock.calls[0][1].entries[0].msgstr).toBe('Human draft');
    expect(mocks.confirm).toHaveBeenCalledWith([
      { source: 'Open 0', translation: 'Human draft', context: 'menu', language: 'fr' },
    ]);
    expect(selectDocumentDirty(useTranslationStore.getState())).toBe(false);
  });

  it('reports a blocked memory confirmation, saves the draft to disk and confirms the repaired tags', async () => {
    const user = userEvent.setup();
    const source = '<b>Sign in to audit</b>';
    const reason = '第 1 项「<b>Sign in to audit</b>」：译文缺少标签 <b>';
    const po = document();
    po.entries[0].msgid = source;
    useTranslationStore.getState().setDocument(po, 'current.po');
    mocks.confirm.mockRejectedValueOnce(reason).mockRejectedValueOnce(reason);

    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    function ConnectedEditor() {
      const entry = useTranslationStore((state) => state.entries[0]);
      return <EditorPane entry={entry} onConfirmEntries={result.current.confirmEntries} />;
    }
    renderWithProviders(<ConnectedEditor />);
    const input = screen.getByRole('textbox', { name: '译文编辑' });
    const confirm = screen.getByRole('button', { name: '确认译文 (Ctrl+Enter)' });
    await user.type(input, 'Audit');
    await user.click(confirm);
    expect(await screen.findByText('翻译记忆库确认失败：' + reason)).toBeInTheDocument();
    expect(useTranslationStore.getState().entries[0]).toMatchObject({
      msgstr: 'Audit',
      needsReview: true,
    });
    expect(mocks.mutate).not.toHaveBeenCalled();

    await user.type(input, ' sans balise');
    await act(async () => {
      expect(await result.current.saveFile()).toBe(true);
    });
    expect(
      await screen.findByText('文件将继续保存。记忆库确认失败：' + reason)
    ).toBeInTheDocument();
    expect(mocks.save.mock.calls[0][1].entries[0].msgstr).toBe('Audit sans balise');
    expect(selectDocumentDirty(useTranslationStore.getState())).toBe(false);
    expect(useTranslationStore.getState().entries[0].needsReview).toBe(true);
    expect(mocks.mutate).not.toHaveBeenCalled();

    await user.clear(input);
    await user.type(input, '<b>Audit</b>');
    await user.click(confirm);
    expect(mocks.confirm).toHaveBeenCalledTimes(3);
    expect(mocks.confirm).toHaveBeenLastCalledWith([
      { source, translation: '<b>Audit</b>', context: 'menu', language: 'fr' },
    ]);
    expect(useTranslationStore.getState().entries[0].needsReview).toBe(false);
    expect(mocks.mutate).toHaveBeenCalledOnce();
  });

  it('keeps every selected entry under review and displays the rejected batch items', async () => {
    const user = userEvent.setup();
    const po = document();
    po.entries = [
      { ...po.entries[0], msgid: 'Allowed', msgstr: 'Valide' },
      { ...po.entries[0], msgid: '<b>Sign in to audit</b>', msgstr: 'Audit' },
      { ...po.entries[0], msgid: 'Save {0}', msgstr: 'Enregistrer' },
    ].map((entry) => ({ ...entry, flags: ['fuzzy'] }));
    useTranslationStore.getState().setDocument(po, 'review.po');
    const { entries } = useTranslationStore.getState();
    const reason = '本次确认未写入翻译记忆库。第 2 项缺少标签 <b>；第 3 项缺少 {0}';
    mocks.confirm.mockRejectedValueOnce(reason);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onConfirmEntries={result.current.confirmEntries}
      />
    );
    await user.click(screen.getByRole('button', { name: /确认所有/ }));
    expect(await screen.findByText('翻译记忆库确认失败：' + reason)).toBeInTheDocument();
    expect(mocks.confirm).toHaveBeenCalledExactlyOnceWith(
      po.entries.map((entry) => ({
        source: entry.msgid,
        translation: entry.msgstr,
        language: 'fr',
        context: 'menu',
      }))
    );
    expect(useTranslationStore.getState().entries.map((entry) => entry.needsReview)).toEqual([
      true,
      true,
      true,
    ]);
    expect(useTranslationStore.getState().entries).toBe(entries);
    expect(mocks.mutate).not.toHaveBeenCalled();
  });

  it('keeps the original dirty document on cancel or failed save, and switches on discard', async () => {
    useTranslationStore.getState().updateEntry(0, { msgstr: 'Human edit' });
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(() => result.current.openFile());
    expect(result.current.currentFilePath).toBe('current.po');
    expect(mocks.parse).not.toHaveBeenCalled();
    mocks.unsaved.mockResolvedValue('save');
    mocks.save.mockRejectedValueOnce(new Error('Disk full'));
    await act(() => result.current.openFile());
    expect(result.current.entries[0].msgstr).toBe('Human edit');
    expect(mocks.parse).not.toHaveBeenCalled();
    mocks.unsaved.mockResolvedValue('discard');
    await act(() => result.current.openFile());
    expect(result.current.currentFilePath).toBe('next.po');
  });

  it.each([undefined, '', 'fr_CA'])(
    'preserves the original PO Language header (%s)',
    async (language) => {
      const po = document();
      po.metadata = { 'X-Feature': 'on' };
      if (language !== undefined) po.metadata.Language = language;
      useTranslationStore.getState().setDocument(po, 'current.po');
      const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
      act(() => useTranslationStore.getState().updateEntry(0, { msgstr: 'Edited' }));
      await act(() => result.current.saveFile());
      expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
        'current.po',
        expect.objectContaining({ metadata: po.metadata }),
        undefined
      );
    }
  );

  it('writes Language to a headerless PO when the user changes the target language', async () => {
    const po = document();
    po.metadata = {};
    useTranslationStore.getState().setDocument(po, 'current.po');
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(() => result.current.changeTargetLanguage('ja'));
    await act(() => result.current.saveFile());
    expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
      'output.po',
      expect.objectContaining({
        metadata: { Language: 'ja', 'Plural-Forms': 'nplurals=1; plural=0;' },
      }),
      { path: 'output.po', digest: '' }
    );
  });

  it('retains the current PO and its draft when the parser rejects an empty file', async () => {
    const store = useTranslationStore.getState;
    store().setDraft(0, null, 'Keep this edit');
    const before = store();
    mocks.unsaved.mockResolvedValueOnce('discard');
    mocks.open.mockResolvedValueOnce('empty.po');
    mocks.parse.mockRejectedValueOnce(new Error('PO 文件没有有效条目'));
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    await act(() => result.current.openFile());
    expect(mocks.parse).toHaveBeenCalledExactlyOnceWith('empty.po');
    expect(result.current.isLoadingFile).toBe(false);
    expect(result.current.currentFilePath).toBe('current.po');
    expect(store().document).toBe(before.document);
    expect(store().drafts).toBe(before.drafts);
    expect(selectDocumentDirty(store())).toBe(true);
  });

  it('captures edits made while the save dialog or confirmation transaction is pending', async () => {
    let choose!: (path: string) => void;
    mocks.saveDialog.mockImplementation(
      () =>
        new Promise<string>((resolve) => {
          choose = resolve;
        })
    );
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let saved!: Promise<boolean>;
    act(() => {
      saved = result.current.saveAsFile();
    });
    act(() => useTranslationStore.getState().setDraft(0, null, 'During dialog'));
    let confirm!: (count: number) => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          confirm = resolve;
        })
    );
    await act(async () => {
      choose('brand-new.po');
      await Promise.resolve();
    });
    act(() => useTranslationStore.getState().setDraft(0, null, 'During memory write'));
    expect(mocks.snapshotDestination).toHaveBeenCalledExactlyOnceWith('brand-new.po');
    expect(mocks.snapshotDestination.mock.invocationCallOrder[0]).toBeLessThan(
      mocks.confirm.mock.invocationCallOrder[0]
    );
    await act(async () => {
      confirm(1);
      await saved;
    });
    const file = mocks.save.mock.calls[0][1];
    expect(file.entries[0].msgstr).toBe('During memory write');
    expect(file.entries[0].flags).toContain('fuzzy');
    expect(mocks.save.mock.calls[0][2]).toEqual({ path: 'brand-new.po', digest: '' });
    expect(result.current.currentFilePath).toBe('brand-new.po');
  });

  it.each([
    { initial: 'clean', kind: 'draft', choice: 'cancel' },
    { initial: 'dirty', kind: 'draft', choice: 'discard' },
    { initial: 'dirty', kind: 'committed', choice: 'cancel' },
    { initial: 'clean', kind: 'committed', choice: 'save' },
  ] as const)(
    'rechecks edits during open ($initial, $kind, $choice)',
    async ({ initial, kind, choice }) => {
      const store = useTranslationStore.getState;
      const parse = deferred<PODocument>();
      const decision = deferred<'save' | 'cancel' | 'discard'>();
      mocks.parse.mockReturnValueOnce(parse.promise);
      if (initial === 'dirty') {
        store().setDraft(0, null, 'Before open');
        mocks.unsaved.mockResolvedValueOnce('discard');
      }
      mocks.unsaved.mockReturnValueOnce(decision.promise);
      const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
      let opening!: Promise<void>;
      await act(async () => {
        opening = result.current.openFile();
      });
      expect(mocks.parse).toHaveBeenCalledExactlyOnceWith('next.po');
      act(() => {
        if (kind === 'draft') store().setDraft(0, null, 'During parse');
        else store().updateEntry(1, { msgstr: 'During parse' });
      });
      await act(async () => {
        parse.resolve(document('Next'));
      });
      expect(mocks.unsaved).toHaveBeenCalledTimes(initial === 'dirty' ? 2 : 1);
      expect(result.current.currentFilePath).toBe('current.po');
      await act(async () => {
        decision.resolve(choice);
        await opening;
      });
      expect(result.current.isLoadingFile).toBe(false);
      if (choice === 'cancel') {
        expect(result.current.currentFilePath).toBe('current.po');
        const edit =
          kind === 'draft' ? Object.values(store().drafts)[0]?.value : store().entries[1].msgstr;
        expect(edit).toBe('During parse');
        expect(selectDocumentDirty(store())).toBe(true);
      } else {
        expect(result.current.currentFilePath).toBe('next.po');
        expect(store().drafts).toEqual({});
      }
      if (choice === 'save') {
        expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
          'current.po',
          expect.objectContaining({
            entries: expect.arrayContaining([expect.objectContaining({ msgstr: 'During parse' })]),
          }),
          undefined
        );
      } else {
        expect(mocks.save).not.toHaveBeenCalled();
      }
    }
  );

  it.each([
    { path: 'current.po', editAgain: false },
    { path: './current.po', editAgain: true },
  ])('rereads a file saved during open ($path)', async ({ path, editAgain }) => {
    const firstRead = deferred<PODocument>();
    const reread = deferred<PODocument>();
    const write = deferred<void>();
    let disk = document();
    mocks.open.mockResolvedValueOnce(path);
    mocks.parse.mockReturnValueOnce(firstRead.promise).mockReturnValueOnce(reread.promise);
    mocks.unsaved.mockResolvedValueOnce('save');
    mocks.save.mockImplementationOnce(async (_path: string, snapshot: PODocument) => {
      await write.promise;
      disk = snapshot;
    });
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let opening!: Promise<void>;
    await act(async () => {
      opening = result.current.openFile();
    });
    act(() => useTranslationStore.getState().setDraft(0, null, 'Saved during open'));
    await act(async () => firstRead.resolve(disk));
    expect(mocks.save).toHaveBeenCalledTimes(1);
    expect(mocks.parse).toHaveBeenCalledExactlyOnceWith(path);
    await act(async () => write.resolve());
    expect(mocks.parse.mock.calls).toEqual([[path], [path]]);
    expect(disk.entries[0].msgstr).toBe('Saved during open');

    if (editAgain) act(() => useTranslationStore.getState().setDraft(0, null, 'After save'));
    await act(async () => {
      reread.resolve(disk);
      await opening;
    });
    expect(result.current.entries[0].msgstr).toBe('Saved during open');
    expect(result.current.isLoadingFile).toBe(false);
    expect(selectDocumentDirty(useTranslationStore.getState())).toBe(editAgain);
    if (editAgain) {
      expect(mocks.unsaved).toHaveBeenCalledTimes(2);
      expect(result.current.currentFilePath).toBe('current.po');
      expect(Object.values(useTranslationStore.getState().drafts)[0]?.value).toBe('After save');
    } else {
      expect(mocks.unsaved).toHaveBeenCalledOnce();
      expect(useTranslationStore.getState().document?.entries[0].msgstr).toBe('Saved during open');
    }
  });

  it('blocks old-document actions until the latest open settles', async () => {
    const parse = deferred<PODocument>();
    mocks.parse.mockReturnValueOnce(parse.promise);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let opening!: Promise<void>;
    await act(async () => {
      opening = result.current.openFile();
    });
    expect(result.current.isLoadingFile).toBe(true);
    await act(async () => {
      await result.current.translateAll();
      await result.current.handleTranslateSelected([1]);
      expect(await result.current.saveFile()).toBe(false);
    });
    expect(mocks.translate).not.toHaveBeenCalled();
    expect(mocks.save).not.toHaveBeenCalled();
    await act(async () => {
      parse.reject(new Error('Incomplete PO'));
      await opening;
    });
    expect(result.current.isLoadingFile).toBe(false);
    expect(result.current.currentFilePath).toBe('current.po');
    mocks.translate.mockResolvedValueOnce(batchResult);
    await act(() => result.current.translateAll());
    expect(mocks.translate).toHaveBeenCalledOnce();
  });

  it.each(['success', 'failure', 'cancel'])(
    'isolates a late task after switching (%s)',
    async (outcome) => {
      const old = deferred<BatchResultWithTaskId>();
      const next = deferred<BatchResultWithTaskId>();
      mocks.translate.mockReturnValueOnce(old.promise).mockReturnValueOnce(next.promise);
      const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
      let oldRun!: Promise<void>;
      act(() => {
        oldRun = result.current.translateAll();
      });
      const oldEvents: TranslationCallbacks = mocks.translate.mock.calls[0][2];
      await act(() => result.current.openFile());
      expect(mocks.cancel).toHaveBeenCalledOnce();
      expect(result.current.isTranslating).toBe(false);
      expect(result.current.currentFilePath).toBe('next.po');
      act(() => useTranslationStore.getState().setDraft(1, null, 'New document edit'));
      await act(() => result.current.saveFile());
      expect(mocks.save).toHaveBeenCalledExactlyOnceWith(
        'next.po',
        expect.objectContaining({
          entries: expect.arrayContaining([
            expect.objectContaining({ msgstr: 'New document edit' }),
          ]),
        }),
        undefined
      );
      let newRun!: Promise<void>;
      act(() => {
        newRun = result.current.handleTranslateSelected([0]);
      });
      expect(mocks.translate).toHaveBeenCalledTimes(2);
      const newEvents: TranslationCallbacks = mocks.translate.mock.calls[1][2];
      act(() => newEvents.onProgress?.(1, 4, 25));
      const stale = { index: 0, translation: 'Old result', source: 'ai' as const };
      await act(async () => {
        oldEvents.onItems?.([stale]);
        oldEvents.onProgress?.(5, 5, 100);
        if (outcome === 'failure') old.reject(new Error('Old request failed'));
        else old.resolve({ ...batchResult, cancelled: outcome === 'cancel', items: [stale] });
        await oldRun;
      });
      expect(result.current.isTranslating).toBe(true);
      expect(result.current.progress).toBe(25);
      expect(result.current.entries[0].msgstr).toBe('');
      const fresh = { ...stale, translation: 'New result' };
      await act(async () => {
        newEvents.onItems?.([fresh]);
        next.resolve({ ...batchResult, task_id: 2, cancelled: false, items: [fresh] });
        await newRun;
      });
      expect(result.current.isTranslating).toBe(false);
      expect(result.current.entries.map((entry) => entry.msgstr)).toEqual([
        'New result',
        'New document edit',
      ]);
    }
  );

  it('releases the task owner even when its document has changed', async () => {
    const old = deferred<BatchResultWithTaskId>();
    mocks.translate.mockReturnValueOnce(old.promise).mockResolvedValueOnce(batchResult);
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let running!: Promise<void>;
    act(() => {
      running = result.current.translateAll();
    });
    expect(result.current.isTranslating).toBe(true);
    act(() => useTranslationStore.getState().setDocument(document('Replacement'), 'other.po'));
    await act(async () => {
      old.resolve({
        ...batchResult,
        cancelled: false,
        items: [{ index: 0, translation: 'Stale', source: 'ai' }],
      });
      await running;
    });
    expect(result.current.entries[0].msgstr).toBe('');
    expect(result.current.isTranslating).toBe(false);
    await act(() => result.current.saveFile());
    expect(mocks.save).toHaveBeenCalledWith('other.po', expect.anything(), undefined);
    await act(() => result.current.translateAll());
    expect(mocks.translate).toHaveBeenCalledTimes(2);
  });

  it.each(['draft', 'committed'])('protects %s human edits from a late AI result', async (kind) => {
    let callback!: TranslationCallbacks;
    let finish!: (value: BatchResultWithTaskId) => void;
    mocks.translate.mockImplementation((_inputs, _language, callbacks) => {
      callback = callbacks;
      return new Promise<BatchResultWithTaskId>((resolve) => {
        finish = resolve;
      });
    });
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let running!: Promise<void>;
    act(() => {
      running = result.current.handleTranslateSelected([0]);
    });
    act(() => {
      if (kind === 'draft') useTranslationStore.getState().setDraft(0, null, 'Human');
      else useTranslationStore.getState().updateEntry(0, { msgstr: 'Human', needsReview: false });
      callback.onItems?.([{ index: 0, translation: 'Late AI', source: 'ai' }]);
    });
    expect(useTranslationStore.getState().entries[0].msgstr).toBe(kind === 'draft' ? '' : 'Human');
    await act(async () => {
      finish(batchResult);
      await running;
    });
    if (kind === 'draft')
      expect(Object.values(useTranslationStore.getState().drafts)[0].value).toBe('Human');
  });

  it('does not mark newer edits confirmed after a pending memory write', async () => {
    useTranslationStore.getState().setDraft(0, null, 'Reviewed');
    let finish!: (count: number) => void;
    mocks.confirm.mockImplementation(
      () =>
        new Promise<number>((resolve) => {
          finish = resolve;
        })
    );
    const confirming = confirmDocumentEntries([0]);
    await Promise.resolve();
    await Promise.resolve();
    useTranslationStore.getState().setDraft(0, null, 'New draft');
    finish(1);
    await confirming;
    expect(useTranslationStore.getState().entries[0].needsReview).toBe(true);
    expect(Object.values(useTranslationStore.getState().drafts)[0].value).toBe('New draft');
  });

  it('prevents closing a dirty window until the chosen save has succeeded', async () => {
    useTranslationStore.getState().setDraft(0, null, 'Keep me');
    renderHook(useTranslationFlow, { wrapper: TestProviders });
    const preventDefault = vi.fn();
    await act(async () => {
      mocks.closeHandler?.({ preventDefault });
      await Promise.resolve();
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(mocks.destroy).not.toHaveBeenCalled();
    mocks.unsaved.mockResolvedValue('save');
    await act(async () => {
      mocks.closeHandler?.({ preventDefault });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
    expect(mocks.save.mock.calls[0][1].entries[0].msgstr).toBe('Keep me');
  });

  it('destroys a clean window without a second close request', async () => {
    renderHook(useTranslationFlow, { wrapper: TestProviders });
    const preventDefault = vi.fn();
    await act(async () => {
      mocks.closeHandler?.({ preventDefault });
    });
    expect(preventDefault).toHaveBeenCalledOnce();
    expect(mocks.unsaved).not.toHaveBeenCalled();
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('prevents repeated close requests from bypassing a pending unsaved prompt', async () => {
    useTranslationStore.getState().setDraft(0, null, 'Keep me');
    let choose!: (choice: 'cancel' | 'discard') => void;
    mocks.unsaved.mockImplementationOnce(
      () =>
        new Promise<'cancel' | 'discard'>((resolve) => {
          choose = resolve;
        })
    );
    renderHook(useTranslationFlow, { wrapper: TestProviders });
    const preventDefault = vi.fn();
    await act(async () => {
      mocks.closeHandler?.({ preventDefault });
      mocks.closeHandler?.({ preventDefault });
    });
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(mocks.unsaved).toHaveBeenCalledOnce();
    expect(mocks.destroy).not.toHaveBeenCalled();
    await act(async () => choose('cancel'));
    expect(Object.values(useTranslationStore.getState().drafts)[0].value).toBe('Keep me');
    expect(mocks.destroy).not.toHaveBeenCalled();
    mocks.unsaved.mockResolvedValueOnce('discard');
    await act(async () => mocks.closeHandler?.({ preventDefault }));
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });

  it('shows a native destroy failure and permits retry instead of silently allowing a close', async () => {
    mocks.destroy.mockRejectedValueOnce(new Error('native close denied'));
    renderHook(useTranslationFlow, { wrapper: TestProviders });
    const preventDefault = vi.fn();
    await act(async () => mocks.closeHandler?.({ preventDefault }));
    expect(await screen.findByText(/native close denied/)).toBeInTheDocument();
    await act(async () => mocks.closeHandler?.({ preventDefault }));
    expect(preventDefault).toHaveBeenCalledTimes(2);
    expect(mocks.destroy).toHaveBeenCalledTimes(2);
  });

  it('waits for cancellation of a running translation before destroying the window', async () => {
    let finish!: (value: BatchResultWithTaskId) => void;
    mocks.translate.mockImplementationOnce(
      () =>
        new Promise<BatchResultWithTaskId>((resolve) => {
          finish = resolve;
        })
    );
    let releaseCancellation!: () => void;
    mocks.cancel.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          releaseCancellation = () => {
            finish(batchResult);
            resolve();
          };
        })
    );
    const { result } = renderHook(useTranslationFlow, { wrapper: TestProviders });
    let translating!: Promise<void>;
    act(() => {
      translating = result.current.handleTranslateSelected([0]);
    });
    const preventDefault = vi.fn();
    await act(async () => mocks.closeHandler?.({ preventDefault }));
    expect(mocks.cancel).toHaveBeenCalledOnce();
    expect(mocks.destroy).not.toHaveBeenCalled();
    await act(async () => {
      releaseCancellation();
      await translating;
    });
    expect(mocks.destroy).toHaveBeenCalledOnce();
  });
});
