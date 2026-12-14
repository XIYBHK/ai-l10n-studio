import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Modal, Input } from 'antd';
import { mockIPC } from '@tauri-apps/api/mocks';
import { EditorPane } from '../../components/EditorPane';
import { confirmDocumentEntries } from '../../services/documentActions';
import i18n from '../../i18n/config';
import { shouldSuggestTerm } from '../../utils/termAnalyzer';
import { useTranslationStore } from '../../store/useTranslationStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';
import type { TermEntry } from '../../types/generated/TermEntry';

const settings = vi.hoisted(() => ({
  configured: false,
  terms: [] as TermEntry[],
  refresh: vi.fn(),
}));

function deferredSuggestion() {
  let resolve!: (translation: string) => void;
  const promise = new Promise<string>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

vi.mock('../../hooks/useConfig', () => ({
  useActiveAIConfig: () => ({
    activeAIConfig: settings.configured ? { model: 'test-model' } : null,
  }),
}));

vi.mock('../../hooks/useTermLibrary', () => ({
  useTermLibrary: () => ({
    refresh: settings.refresh,
    termLibrary: { revision: 3, terms: settings.terms },
  }),
}));

const createEntry = (overrides: Partial<POEntry> = {}): POEntry => ({
  comments: [],
  translator_comments: '',
  msgid_plural: null,
  msgstr_plural: [],
  flags: [],
  occurrences: [],
  obsolete: false,
  previous_msgid: null,
  previous_msgid_plural: null,
  previous_msgctxt: null,
  msgctxt: '',
  msgid: 'Open project',
  msgstr: 'Ouvrir le projet',
  line_start: 42,
  ...overrides,
});

describe('glossary suggestions on manual confirmation', () => {
  const phrase = createEntry({
    flags: ['fuzzy'],
    msgid: 'Beacon',
    msgctxt: 'map.marker',
    msgstr: '灯塔',
  });

  function WithConfirmation() {
    const entry = useTranslationStore((state) => state.currentEntry);
    return (
      <EditorPane
        entry={entry}
        onConfirmEntries={async (indices) => {
          await confirmDocumentEntries(indices);
        }}
      />
    );
  }

  async function revise(source?: POEntry['translationSource'], fail = false) {
    const confirm = vi.fn().mockResolvedValue(1);
    if (fail) confirm.mockRejectedValueOnce(new Error('offline'));
    const add = vi.fn();
    mockIPC((command, args) => {
      if (command === 'confirm_translations') return confirm(args);
      if (command === 'add_term_to_library') return add(args);
      return null;
    });
    useTranslationStore.getState().setDocument(
      {
        header: null,
        metadata: { Language: 'zh-CN' },
        metadata_is_fuzzy: false,
        entries: [phrase, createEntry()],
      },
      'test.po'
    );
    if (source) useTranslationStore.getState().updateEntry(0, { translationSource: source });
    renderWithProviders(<WithConfirmation />);
    const input = screen.getByDisplayValue(phrase.msgstr);
    const user = userEvent.setup();
    await user.clear(input);
    await user.type(input, '信标');
    await user.keyboard('{Control>}{Enter}{/Control}');
    await screen.findByText(fail ? /确认失败/ : /译文已确认/, {
      selector: '.ant-message-notice *',
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(add).not.toHaveBeenCalled();
    expect(useTranslationStore.getState().acceptedTranslationUpdate?.indices ?? null).toEqual(
      fail ? null : [0]
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(input).toHaveFocus();
    return { user, add, confirm, input };
  }

  beforeEach(() => {
    settings.configured = false;
    settings.terms = [];
    useTranslationStore.getState().reset();
  });

  afterEach(async () => {
    await act(async () => i18n.changeLanguage('zh-CN'));
  });

  it.each([undefined, 'tm', 'dedup'] as const)(
    'does not misattribute imported fuzzy or reused text to AI (source: %s)',
    async (source) => {
      await revise(source);
      expect(screen.queryByText('术语建议')).not.toBeInTheDocument();
      expect(useTranslationStore.getState().currentEntry?.needsReview).toBe(false);
    }
  );

  it.each([
    ['Press {Key}', '按下', '按下 {Key}'],
    ['Count %d', '数量 %s', '数量 %d'],
    ['<b>Map</b>', '地图', '<b>地图</b>'],
    ['Exit', '退出\n', '退出'],
    ['Title', 'Menu', 'ＭＥＮＵ！'],
    ['Key', 'A-B 1', 'AB 2'],
    ['Name', 'café', 'cafe\u0301'],
    ['Hint', '打开', ''],
    ['Find the hidden compass.', '找到指南针', '找出藏好的罗盘'],
  ])('ignores structural and non-phrase revisions for %s', (msgid, msgstr, revision) => {
    expect(
      shouldSuggestTerm(
        { ...phrase, msgid, msgstr, needsReview: true, translationSource: 'ai' },
        revision
      )
    ).toBe(false);
  });

  it('offers a localized inline suggestion and only writes its exact scope on request', async () => {
    const { user, add, confirm, input } = await revise('ai');
    const suggestion = screen.getByRole('region', { name: '术语建议' });
    expect(suggestion).toHaveTextContent('Beacon · AI 译文「灯塔」→「信标」');
    await act(async () => i18n.changeLanguage('en-US'));
    expect(suggestion).toHaveAccessibleName('Glossary suggestion');
    await user.click(within(suggestion).getByRole('button', { name: 'Add to glossary' }));
    expect(add).toHaveBeenCalledExactlyOnceWith({
      source: 'Beacon',
      aiTranslation: '灯塔',
      userTranslation: '信标',
      context: 'map.marker',
      language: 'zh-CN',
      expectedRevision: 3,
    });
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(input).toHaveFocus();
    expect(suggestion).not.toBeInTheDocument();
  });

  it.each(['dismiss', 'edit', 'navigate'])(
    'drops a suggestion on %s without writing',
    async (action) => {
      const { user, add, input } = await revise('ai');
      const suggestion = screen.getByRole('region', { name: '术语建议' });
      if (action === 'dismiss') {
        await user.click(within(suggestion).getByRole('button', { name: '忽略' }));
        expect(input).toHaveFocus();
      } else if (action === 'edit') {
        await user.type(input, '点');
        expect(input).toHaveValue('信标点');
      } else {
        act(() => useTranslationStore.getState().nextEntry());
        act(() => useTranslationStore.getState().previousEntry());
      }
      expect(screen.queryByText('术语建议')).not.toBeInTheDocument();
      expect(add).not.toHaveBeenCalled();
    }
  );

  it('refreshes the glossary revision without waiting for optional AI summarization', async () => {
    settings.configured = true;
    const { user } = await revise('ai');
    const summary = deferredSuggestion();
    const generate = vi.fn(() => summary.promise);
    mockIPC((command) => {
      if (command === 'should_update_style_summary') return true;
      if (command === 'generate_style_summary') return generate();
      return null;
    });
    await user.click(screen.getByRole('button', { name: '加入术语库' }));
    await waitFor(() => expect(generate).toHaveBeenCalledOnce());
    expect(settings.refresh).toHaveBeenCalledTimes(1);
    await act(async () => summary.resolve('style'));
    await waitFor(() => expect(settings.refresh).toHaveBeenCalledTimes(2));
  });

  it('does not offer to replace a matching scoped glossary rule', async () => {
    settings.terms = [
      {
        source: 'Beacon',
        user_translation: '烽火台',
        ai_translation: '灯塔',
        context: 'map.marker',
        language: 'zh-Hans',
        frequency: 3,
        created_at: '',
      },
    ];
    await revise('ai');
    expect(screen.queryByText('术语建议')).not.toBeInTheDocument();
  });

  it('keeps the edit pending and never suggests a term if confirmation fails', async () => {
    const { input } = await revise('ai', true);
    expect(input).toHaveValue('信标');
    expect(useTranslationStore.getState().currentEntry?.needsReview).toBe(true);
    expect(screen.queryByText('术语建议')).not.toBeInTheDocument();
  });
});

describe('EditorPane', () => {
  beforeEach(() => {
    settings.configured = false;
    settings.terms = [];
    useTranslationStore.getState().reset();
  });

  it('shows a configuration hint and enables only generation for an empty draft', () => {
    const entry = createEntry({ msgstr: '' });
    useTranslationStore.getState().setEntries([entry]);
    const pane = <EditorPane entry={entry} onConfirmEntries={vi.fn()} />;
    const view = renderWithProviders(pane);
    expect(screen.getByText('请先在 AI 设置中选择默认模型。')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'AI 生成' })).toBeDisabled();

    settings.configured = true;
    view.rerender(<EditorPane entry={entry} onConfirmEntries={vi.fn()} />);
    expect(screen.getByRole('button', { name: 'AI 生成' })).toBeEnabled();
    for (const name of ['润色语气', '更简洁', '术语对齐']) {
      expect(screen.getByRole('button', { name })).toBeDisabled();
    }
  });

  it('sends the selected mode and QA details, then replaces only the draft after adoption', async () => {
    settings.configured = true;
    const entry = createEntry({
      msgid: 'Open {name}',
      msgctxt: 'menu.file',
      comments: ['Use the imperative'],
    });
    const suggest = vi.fn().mockResolvedValue('Ouvrez {name}');
    mockIPC((cmd, args) => (cmd === 'assist_single_entry' ? suggest(args) : null));
    useTranslationStore.getState().setEntries([entry]);
    const confirm = vi.fn();
    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={confirm} />);
    const input = screen.getByDisplayValue(entry.msgstr);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '润色语气' }));
    expect(suggest).toHaveBeenCalledWith({
      request: expect.objectContaining({
        mode: 'polish',
        source: 'Open {name}',
        currentTarget: entry.msgstr,
        context: 'menu.file',
        comment: 'Use the imperative',
        targetLang: 'zh-CN',
        qaIssues: [expect.stringContaining('{name}')],
      }),
    });
    const card = await screen.findByRole('region', { name: 'AI 建议' });
    const currentLabel = within(card).getByText('当前译文');
    const suggestedLabel = within(card).getByText('建议译文');
    const suggestion = within(card).getByText('Ouvrez {name}');
    expect(suggestion).toBeInTheDocument();
    expect(currentLabel.nextElementSibling).toHaveTextContent(entry.msgstr);
    expect(suggestedLabel.nextElementSibling).toBe(suggestion);
    expect(input).toHaveValue(entry.msgstr);
    expect(useTranslationStore.getState().drafts).toEqual({});

    await user.click(within(card).getByRole('button', { name: '采纳替换' }));
    expect(input).toHaveValue('Ouvrez {name}');
    expect(input).toHaveFocus();
    expect(confirm).not.toHaveBeenCalled();
    expect(useTranslationStore.getState().entries[0].msgstr).toBe(entry.msgstr);
    expect(screen.queryByRole('region', { name: 'AI 建议' })).not.toBeInTheDocument();
  });

  it('keeps the translation on failure or dismissal', async () => {
    settings.configured = true;
    const entry = createEntry();
    const suggest = vi.fn().mockRejectedValueOnce('offline').mockResolvedValueOnce('Ouvrir');
    mockIPC((cmd) => (cmd === 'assist_single_entry' ? suggest() : null));
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={vi.fn()} />);
    const user = userEvent.setup();
    const concise = screen.getByRole('button', { name: '更简洁' });
    await user.click(concise);
    expect(await screen.findByText('未能获取有效建议，请重试或检查 AI 设置。')).toBeInTheDocument();
    await user.click(concise);
    await user.click(await screen.findByRole('button', { name: '忽略' }));
    expect(screen.getByDisplayValue(entry.msgstr)).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: 'AI 建议' })).not.toBeInTheDocument();
    expect(concise).toHaveFocus();
  });

  it('discards late suggestions after navigating or editing the request draft', async () => {
    settings.configured = true;
    const first = createEntry();
    const second = createEntry({ msgid: 'Close project', line_start: 43 });
    const navigated = deferredSuggestion();
    const edited = deferredSuggestion();
    const suggest = vi
      .fn()
      .mockReturnValueOnce(navigated.promise)
      .mockReturnValueOnce(edited.promise);
    mockIPC((cmd) => (cmd === 'assist_single_entry' ? suggest() : null));
    useTranslationStore.getState().setEntries([first, second]);
    const view = renderWithProviders(<EditorPane entry={first} onConfirmEntries={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'AI 生成' }));
    expect(screen.getByText('正在生成建议…')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: '更简洁' })).toBeDisabled();
    view.rerender(<EditorPane entry={second} onConfirmEntries={vi.fn()} />);
    await act(async () => navigated.resolve('Suggestion for first entry'));
    expect(screen.queryByRole('region', { name: 'AI 建议' })).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '术语对齐' }));
    const input = screen.getByDisplayValue(second.msgstr);
    await user.type(input, ' (draft)');
    await act(async () => edited.resolve('Suggestion for old draft'));
    expect(input).toHaveValue(second.msgstr + ' (draft)');
    expect(screen.queryByRole('region', { name: 'AI 建议' })).not.toBeInTheDocument();
  });

  it('passes both plural source forms and matches, and adopts into only the active slot', async () => {
    settings.configured = true;
    settings.terms = [
      ['One file', 'un fichier'],
      ['files', 'fichiers'],
    ].map(([source, user_translation]) => ({
      source,
      user_translation,
      ai_translation: '',
      context: null,
      language: 'fr',
      frequency: 1,
      created_at: '',
    }));
    const source = createEntry({
      msgid: 'One file',
      msgid_plural: '%d files',
      msgstr: '',
      msgstr_plural: ['Un fichier', '%d fichiers'],
    });
    useTranslationStore.getState().setDocument(
      {
        header: null,
        metadata: { Language: 'fr', 'Plural-Forms': 'nplurals=2; plural=n>1;' },
        metadata_is_fuzzy: false,
        entries: [source],
      },
      'plural.po'
    );
    const entry = useTranslationStore.getState().entries[0];
    const suggest = vi.fn().mockResolvedValue('Un seul fichier');
    mockIPC((cmd, args) => (cmd === 'assist_single_entry' ? suggest(args) : null));
    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={vi.fn()} />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '术语对齐' }));
    expect(suggest).toHaveBeenCalledWith({
      request: expect.objectContaining({
        source: '%d files',
        alternateSource: 'One file',
        currentTarget: 'Un fichier',
        targetLang: 'fr',
        mode: 'align_terms',
        matchedTerms: [
          { source: 'One file', preferred: 'un fichier' },
          { source: 'files', preferred: 'fichiers' },
        ],
      }),
    });
    await user.click(await screen.findByRole('button', { name: '采纳替换' }));
    expect(screen.getByDisplayValue('Un seul fichier')).toBeInTheDocument();
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByText('复数形式 1'));
    expect(screen.getByDisplayValue('%d fichiers')).toBeInTheDocument();
  });

  it('renders the current entry source and translation', () => {
    const entry = createEntry({
      comments: ['Shown in the file menu'],
      msgctxt: 'menu.file',
    });
    useTranslationStore.getState().setEntries([entry]);

    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={async () => {}} />);

    expect(screen.getByText('Open project')).toBeInTheDocument();
    expect(screen.getByText('Shown in the file menu')).toBeInTheDocument();
    expect(screen.getByDisplayValue('Ouvrir le projet')).toBeInTheDocument();
    expect(screen.getByText(/42/)).toBeInTheDocument();
  });
  it('shows a memory result as awaiting review and marks an edited confirmed result for review', async () => {
    const user = userEvent.setup();
    const entry = createEntry({ needsReview: true, translationSource: 'tm' });
    useTranslationStore.getState().setEntries([entry]);
    const view = renderWithProviders(<EditorPane entry={entry} onConfirmEntries={vi.fn()} />);
    expect(screen.getByTestId('editor-review-status')).toHaveTextContent('待确认');
    const confirmed = { ...entry, needsReview: false };
    act(() => useTranslationStore.getState().setEntries([confirmed]));
    view.rerender(<EditorPane entry={confirmed} onConfirmEntries={vi.fn()} />);
    expect(screen.getByTestId('editor-review-status')).toHaveTextContent('已翻译');
    await user.type(screen.getByDisplayValue('Ouvrir le projet'), ' edited');
    expect(screen.getByTestId('editor-review-status')).toHaveTextContent('待确认');
  });
  it('confirms an unchanged memory result with both Ctrl+Enter and the toolbar button', async () => {
    const user = userEvent.setup();
    const entry = createEntry({ needsReview: true, translationSource: 'tm' });
    const confirm = vi.fn().mockResolvedValue(undefined);
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={confirm} />);
    const button = screen.getByRole('button', { name: '确认译文 (Ctrl+Enter)' });
    expect(button).toBeEnabled();
    await user.click(screen.getByDisplayValue('Ouvrir le projet'));
    await user.keyboard('{Control>}{Enter}{/Control}');
    await waitFor(() => expect(confirm).toHaveBeenCalledWith([0]));
    await waitFor(() => expect(button).toBeEnabled());
    await user.click(button);
    expect(confirm).toHaveBeenCalledTimes(2);
  });
  it('keeps confirmation available when an existing translation is cleared in a draft', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const confirm = vi.fn().mockResolvedValue(undefined);
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={confirm} />);
    await user.clear(screen.getByDisplayValue('Ouvrir le projet'));
    const button = screen.getByRole('button', { name: '确认译文 (Ctrl+Enter)' });
    expect(button).toBeEnabled();
    await user.click(button);
    expect(confirm).toHaveBeenCalledWith([0]);
  });

  it('saves edited translation changes through onEntryUpdate', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const onConfirmEntries = vi.fn().mockResolvedValue(undefined);
    useTranslationStore.getState().setEntries([entry]);

    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={onConfirmEntries} />);

    const translationInput = screen.getByDisplayValue('Ouvrir le projet');
    await user.clear(translationInput);
    await user.type(translationInput, 'Projet ouvert');

    await user.keyboard('{Control>}{Enter}{/Control}');

    expect(onConfirmEntries).toHaveBeenCalledWith([0]);
  });

  it('cancels unsaved edits from the toolbar and restores the original translation', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const onConfirmEntries = vi.fn().mockResolvedValue(undefined);
    useTranslationStore.getState().setEntries([entry]);

    renderWithProviders(<EditorPane entry={entry} onConfirmEntries={onConfirmEntries} />);

    const translationInput = screen.getByDisplayValue('Ouvrir le projet');
    await user.clear(translationInput);
    await user.type(translationInput, 'Draft translation');
    expect(translationInput).toHaveValue('Draft translation');

    await user.click(screen.getByRole('button', { name: /Esc/ }));

    await waitFor(() => expect(translationInput).toHaveValue('Ouvrir le projet'));
    expect(onConfirmEntries).not.toHaveBeenCalled();
  });

  it('shows the empty editor state when no entry is selected', () => {
    renderWithProviders(<EditorPane entry={null} onConfirmEntries={async () => {}} />);

    expect(screen.getByText('Ctrl + O')).toBeInTheDocument();
    expect(screen.queryByDisplayValue('Ouvrir le projet')).not.toBeInTheDocument();
  });

  it('does not cancel or navigate the editor when a dialog receives shortcuts', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const navigate = vi.fn();
    const close = vi.fn();
    useTranslationStore.getState().setEntries([entry]);
    const view = renderWithProviders(
      <EditorPane entry={entry} onConfirmEntries={vi.fn()} onNavigateNext={navigate} />
    );
    const editor = screen.getByDisplayValue('Ouvrir le projet');
    await user.clear(editor);
    await user.type(editor, 'Pending editor draft');
    view.rerender(
      <>
        <EditorPane entry={entry} onConfirmEntries={vi.fn()} onNavigateNext={navigate} />
        <Modal open onCancel={close}>
          <Input aria-label="Dialog field" />
        </Modal>
      </>
    );
    await user.click(screen.getByRole('textbox', { name: 'Dialog field' }));
    await user.keyboard('{Control>}{ArrowDown}{/Control}{Escape}');
    expect(navigate).not.toHaveBeenCalled();
    expect(editor).toHaveValue('Pending editor draft');
  });

  it('protects background drafts when modal focus is outside its dialog section', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const confirm = vi.fn();
    const navigate = vi.fn();
    useTranslationStore.getState().setEntries([entry]);
    const pane = <EditorPane entry={entry} onConfirmEntries={confirm} onNavigateNext={navigate} />;
    const view = renderWithProviders(pane);
    const editor = screen.getByDisplayValue('Ouvrir le projet');
    await user.clear(editor);
    await user.type(editor, 'Pending editor draft');
    view.rerender(
      <>
        {pane}
        <div tabIndex={-1} data-testid="modal-portal-root">
          <section role="dialog" aria-modal="true">
            Assistant
          </section>
        </div>
      </>
    );
    const rectangles = [new DOMRect(0, 0, 320, 700)];
    vi.spyOn(screen.getByRole('dialog'), 'getClientRects').mockReturnValue(
      Object.assign(rectangles, { item: (index: number) => rectangles[index] ?? null })
    );
    act(() => screen.getByTestId('modal-portal-root').focus());
    await user.keyboard('{Control>}{Enter}{ArrowDown}{/Control}{Escape}');
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(editor).toHaveValue('Pending editor draft');
    view.rerender(pane);
    await user.click(editor);
    await user.keyboard('{Escape}');
    expect(editor).toHaveValue('Ouvrir le projet');
  });

  it('edits the selected plural form without replacing the other forms', async () => {
    const user = userEvent.setup();
    const entry = createEntry({
      msgid: 'File',
      msgid_plural: 'Files',
      msgstr: '',
      msgstr_plural: ['Fichier', 'Fichiers'],
    });
    useTranslationStore.getState().setDocument(
      {
        header: null,
        metadata: { 'Plural-Forms': 'nplurals=2; plural=n>1;' },
        metadata_is_fuzzy: false,
        entries: [entry],
      },
      'plural.po'
    );
    const onConfirmEntries = vi.fn().mockResolvedValue(undefined);
    renderWithProviders(
      <EditorPane
        entry={useTranslationStore.getState().entries[0]}
        onConfirmEntries={onConfirmEntries}
      />
    );
    await user.click(screen.getByRole('combobox'));
    await user.click(screen.getByText('复数形式 1'));
    const input = screen.getByDisplayValue('Fichiers');
    await user.clear(input);
    await user.type(input, 'Plusieurs fichiers');
    await user.keyboard('{Control>}{Enter}{/Control}');
    expect(onConfirmEntries).toHaveBeenCalledWith([0]);
  });

  it('navigates twice with Ctrl+ArrowDown while keeping the translation editor focused', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const onNavigateNext = vi.fn();
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(
      <EditorPane entry={entry} onConfirmEntries={vi.fn()} onNavigateNext={onNavigateNext} />
    );
    const editor = screen.getByDisplayValue('Ouvrir le projet');
    await user.click(editor);
    await user.keyboard('{Control>}{ArrowDown}{/Control}{Control>}{ArrowDown}{/Control}');
    expect(onNavigateNext).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(editor);
  });

  it('uses toolbar navigation buttons without relying on keyboard focus changes', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const onNavigatePrev = vi.fn();
    const onNavigateNext = vi.fn();
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(
      <EditorPane
        entry={entry}
        onConfirmEntries={vi.fn()}
        onNavigatePrev={onNavigatePrev}
        onNavigateNext={onNavigateNext}
        canNavigatePrev
        canNavigateNext
      />
    );
    const toolbar = screen.getByRole('toolbar');
    const navigationButtons = within(toolbar).getAllByRole('button').slice(0, 2);
    await user.click(navigationButtons[1]);
    await user.click(navigationButtons[0]);
    expect(onNavigateNext).toHaveBeenCalledTimes(1);
    expect(onNavigatePrev).toHaveBeenCalledTimes(1);
  });
  it('does not navigate, confirm or discard background drafts from other workspace controls', async () => {
    const user = userEvent.setup();
    const entry = createEntry();
    const confirm = vi.fn();
    const navigate = vi.fn();
    useTranslationStore.getState().setEntries([entry]);
    renderWithProviders(
      <>
        <EditorPane entry={entry} onConfirmEntries={confirm} onNavigateNext={navigate} />
        <aside>
          <button>Assistant action</button>
          <textarea aria-label="Other workspace input" />
        </aside>
      </>
    );
    const editor = screen.getByDisplayValue('Ouvrir le projet');
    await user.clear(editor);
    await user.type(editor, 'Pending draft');
    for (const control of [
      screen.getByRole('button', { name: 'Assistant action' }),
      screen.getByRole('textbox', { name: 'Other workspace input' }),
    ]) {
      await user.click(control);
      await user.keyboard('{Control>}{ArrowDown}{Enter}{/Control}{Escape}');
      expect(document.activeElement).toBe(control);
    }
    expect(confirm).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
    expect(editor).toHaveValue('Pending draft');
  });
});
