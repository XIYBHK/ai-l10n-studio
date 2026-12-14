import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { mockIPC } from '@tauri-apps/api/mocks';
import { ConfigProvider } from 'antd';
import { TranslationWorkspace } from '../../components/TranslationWorkspace';
import { localizationFileCommands } from '../../services/fileCommands';
import { useTranslationStore } from '../../store/useTranslationStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: vi.fn(({ count }: { count: number }) => ({
    scrollToIndex: vi.fn(),
    getTotalSize: () => count * 80,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        size: 80,
        start: index * 80,
      })),
  })),
}));

vi.mock('../../components/AIWorkspace', () => ({
  AIWorkspace: ({ onResetStats }: { onResetStats: () => void }) => (
    <aside aria-label="AI workspace">
      <button type="button" onClick={onResetStats}>
        Reset stats
      </button>
    </aside>
  ),
}));

vi.mock('../../hooks/useConfig', () => ({
  useActiveAIConfig: () => ({
    activeAIConfig: null,
  }),
}));

vi.mock('../../hooks/useTermLibrary', () => ({
  useTermLibrary: () => ({
    refresh: vi.fn(),
  }),
}));

const createEntry = (overrides: Partial<POEntry> = {}): POEntry => ({
  comments: [],
  msgctxt: '',
  msgid: '',
  msgstr: '',
  line_start: 1,
  translator_comments: '',
  msgid_plural: null,
  msgstr_plural: [],
  flags: [],
  occurrences: [],
  obsolete: false,
  previous_msgid: null,
  previous_msgid_plural: null,
  previous_msgctxt: null,
  ...overrides,
});

const entries: POEntry[] = [
  createEntry({ msgid: 'Save file', line_start: 10 }),
  createEntry({
    msgid: 'Open project',
    msgstr: 'Ouvrir le projet',
    needsReview: true,
    translationSource: 'ai',
    line_start: 20,
  }),
  createEntry({ msgid: 'Close window', msgstr: 'Fermer la fenetre', line_start: 30 }),
];

const renderWorkspace = (overrides: Partial<Parameters<typeof TranslationWorkspace>[0]> = {}) => {
  const props = {
    entries,
    currentEntry: entries[1],
    isTranslating: false,
    progress: 0,
    currentFilePath: 'C:\\projects\\messages.po',
    onEntrySelect: vi.fn(),
    onTranslateSelected: vi.fn(),
    onContextualRefine: vi.fn(),
    onConfirmEntries: vi.fn().mockResolvedValue(undefined),
    onResetStats: vi.fn(),
    ...overrides,
  };

  useTranslationStore.getState().setEntries(props.entries);
  useTranslationStore.getState().setCurrentEntry(props.currentEntry);

  renderWithProviders(<TranslationWorkspace {...props} />);

  return props;
};

describe('TranslationWorkspace', () => {
  beforeEach(() => {
    useTranslationStore.getState().reset();
  });

  it('shows distinct interrupted batch counts and locates the original file entry', async () => {
    const user = userEvent.setup();
    const resume = vi.fn();
    const dismiss = vi.fn();
    const props = renderWorkspace({
      interruptedRun: {
        revision: 1,
        targetLanguage: 'fr',
        refine: true,
        cancelled: false,
        completed: 1,
        attempted: 4,
        failure: {
          reason: 'Invalid placeholder',
          batch_start: 1,
          batch_end: 3,
          failed_indices: [2],
        },
        reason: 'Invalid placeholder',
        locations: [{ entryIndex: 1, pluralIndex: null, line: 20 }],
        remaining: [{ entryIndex: 1, pluralIndex: null, entryVersion: 0 }],
      },
      onResumeInterruptedRun: resume,
      onDismissInterruptedRun: dismiss,
    });
    expect(screen.getByText('已取得 1 项 · 失败批次 2 项 · 未开始 1 项')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /定位条目 #2.*第 20 行/ }));
    expect(props.onEntrySelect).toHaveBeenCalledWith(entries[1]);
    await user.click(screen.getByRole('button', { name: '继续本次余项' }));
    expect(resume).toHaveBeenCalledOnce();
    await user.click(screen.getByRole('button', { name: '关闭本次翻译摘要' }));
    expect(dismiss).toHaveBeenCalledOnce();
  });

  it('unifies real keyboard and toolbar navigation across status groups without stealing editor focus', async () => {
    const user = userEvent.setup({ skipHover: true });
    const actions = {
      onConfirmEntries: vi.fn().mockResolvedValue(undefined),
      onTranslateSelected: vi.fn(),
      onContextualRefine: vi.fn(),
      onResetStats: vi.fn(),
    };
    useTranslationStore.getState().setEntries(entries);
    useTranslationStore.getState().setCurrentEntry(entries[0]);
    function StatefulWorkspace() {
      const currentEntries = useTranslationStore((state) => state.entries);
      const currentEntry = useTranslationStore((state) => state.currentEntry);
      const selectEntry = useTranslationStore((state) => state.setCurrentEntry);
      return (
        <TranslationWorkspace
          entries={currentEntries}
          currentEntry={currentEntry}
          isTranslating={false}
          progress={0}
          currentFilePath="test.po"
          onEntrySelect={selectEntry}
          {...actions}
        />
      );
    }
    const { container } = renderWithProviders(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <StatefulWorkspace />
      </ConfigProvider>
    );
    const list = within(container.querySelector<HTMLElement>('#entry-list')!);
    const editorPane = within(container.querySelector<HTMLElement>('#main-editor')!);
    const currentRow = () => list.getByLabelText(/^第 \d+ 项：/, { selector: '[role="listitem"]' });
    await user.click(currentRow());
    for (const expectedIndex of [1, 2]) {
      await user.keyboard('{Control>}{ArrowDown}{/Control}');
      await waitFor(() => {
        expect(useTranslationStore.getState().currentIndex).toBe(expectedIndex);
        expect(currentRow()).toHaveFocus();
      });
      const row = currentRow();
      expect(row).toHaveAttribute('data-global-index', String(expectedIndex));
      expect(row).toHaveAttribute('aria-selected', 'true');
    }
    const editor = editorPane.getByLabelText('译文编辑', { selector: 'textarea' });
    await user.click(editor);
    await user.keyboard('{Control>}{ArrowUp}{/Control}');
    expect(useTranslationStore.getState().currentIndex).toBe(1);
    expect(currentRow()).toHaveAttribute('aria-selected', 'true');
    expect(editor).toHaveFocus();
    const previous = editorPane.getByLabelText('上一项 (Ctrl+↑)', { selector: 'button' });
    await user.click(previous);
    expect(useTranslationStore.getState().currentIndex).toBe(0);
    expect(currentRow()).toHaveAttribute('aria-selected', 'true');
    await user.click(currentRow());
    await user.keyboard('{Escape}');
    expect(currentRow()).toHaveAttribute('aria-selected', 'false');
  }, 10000);

  it('offers file import before a document is opened', async () => {
    const user = userEvent.setup();
    const onOpenFile = vi.fn();
    renderWorkspace({ entries: [], currentEntry: null, currentFilePath: null, onOpenFile });
    expect(screen.getByRole('heading', { name: '让文字，自在跨越语言。' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /导入/ }));
    expect(onOpenFile).toHaveBeenCalledOnce();
  });

  it('renders the list, editor, AI panel, and file info together', async () => {
    const user = userEvent.setup();
    const filePath = 'C:\\projects\\messages.po';
    const document = {
      header: null,
      metadata: {},
      metadata_is_fuzzy: false,
      entries: [...entries, createEntry({ msgid: 'Obsolete entry', obsolete: true })],
    };
    const ipc = vi.fn((command: string) => (command === 'parse_po_file' ? document : null));
    mockIPC(ipc);
    const parsed = await localizationFileCommands.parse(filePath);
    useTranslationStore.getState().setDocument(parsed, filePath);
    renderWorkspace({ currentFilePath: filePath, entries: document.entries });

    expect(screen.queryByText('Save file')).not.toBeInTheDocument();
    expect(screen.getAllByText('Open project')).toHaveLength(2);
    expect(screen.getByDisplayValue('Ouvrir le projet')).toBeInTheDocument();
    const assistant = screen.getByRole('button', { name: '翻译助手' });
    expect(assistant).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('complementary', { name: 'AI workspace' })).not.toBeInTheDocument();
    await user.click(assistant);
    expect(await screen.findByRole('complementary', { name: 'AI workspace' })).toBeInTheDocument();
    expect(assistant).toHaveAttribute('aria-expanded', 'true');
    await user.click(assistant);
    expect(assistant).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('heading', { name: 'messages.po' })).toBeInTheDocument();
    expect(screen.getByText('共 3 条条目').closest('.ant-space')).toHaveTextContent(
      /messages\.po\s*·\s*PO\s*·\s*共 3 条条目/
    );
    expect(ipc).toHaveBeenCalledWith('parse_po_file', { filePath });
    const fileCommands = ipc.mock.calls
      .map(([command]) => command)
      .filter((command) =>
        ['parse_po_file', 'detect_file_format', 'get_file_metadata'].includes(command)
      );
    expect(fileCommands).toEqual(['parse_po_file']);
  });

  it.each([
    { format: 'json', badge: 'JSON', formatMetadata: '{"nav":{"home":"Home"}}' },
    { format: 'csv', badge: 'CSV', formatMetadata: '{"headers":["key","source"]}' },
  ])(
    'loads and saves $badge without requesting duplicate metadata',
    async ({ format, badge, formatMetadata }) => {
      const filePath = `C:\\projects\\messages.${badge}`;
      const document = {
        header: null,
        metadata: {},
        metadata_is_fuzzy: false,
        entries: [createEntry({ msgid: 'Home', msgctxt: 'nav.home', line_start: 1 })],
      };
      const ipc = vi.fn((command: string, _args?: unknown) =>
        command === 'parse_localization_file' ? { document, format, formatMetadata } : null
      );
      mockIPC(ipc);
      const parsed = await localizationFileCommands.parse(filePath);
      useTranslationStore.getState().setDocument(parsed, filePath);
      renderWorkspace({
        currentFilePath: filePath,
        entries: parsed.entries,
        currentEntry: parsed.entries[0],
      });

      expect(screen.getByRole('heading', { name: `messages.${badge}` })).toBeInTheDocument();
      expect(screen.getByText('共 1 条条目').closest('.ant-space')).toHaveTextContent(
        new RegExp(`messages\\.${badge}\\s*·\\s*${badge}\\s*·\\s*共 1 条条目`)
      );
      expect(within(screen.getByRole('form')).getByText('nav.home')).toBeInTheDocument();
      const translatedEntries = [{ ...parsed.entries[0], msgstr: '主页' }];
      await localizationFileCommands.save(filePath, { ...parsed, entries: translatedEntries });
      expect(ipc).toHaveBeenCalledWith('parse_localization_file', { filePath });
      expect(ipc).toHaveBeenCalledWith('save_localization_file', {
        filePath,
        document: {
          document: { ...document, entries: translatedEntries },
          format,
          formatMetadata,
        },
      });
      const fileCommands = ipc.mock.calls
        .map(([command]) => command)
        .filter((command) => ['detect_file_format', 'get_file_metadata'].includes(command));
      expect(fileCommands).toEqual([]);
    }
  );

  it('routes list selections and selected translation actions to workspace callbacks', async () => {
    const user = userEvent.setup();
    const props = renderWorkspace();

    await user.click(screen.getByText('未翻译', { selector: 'span' }));
    await user.click(screen.getByText('Save file'));
    expect(props.onEntrySelect).toHaveBeenCalledWith(entries[0]);

    await user.click(screen.getByRole('button', { name: /翻译选中/ }));
    expect(props.onTranslateSelected).toHaveBeenCalledWith([0]);
  });

  it('routes editor saves and stats reset to workspace callbacks', async () => {
    const user = userEvent.setup();
    const props = renderWorkspace({ currentEntry: entries[2] });

    const translationInput = screen.getByDisplayValue('Fermer la fenetre');
    await user.clear(translationInput);
    await user.type(translationInput, 'Fermer la fenetre active');
    await user.keyboard('{Control>}{Enter}{/Control}');

    expect(props.onConfirmEntries).toHaveBeenCalledWith([2]);

    await user.click(screen.getByRole('button', { name: '翻译助手' }));
    const aiPanel = await screen.findByRole('complementary', { name: 'AI workspace' });
    await user.click(within(aiPanel).getByRole('button', { name: 'Reset stats' }));

    expect(props.onResetStats).toHaveBeenCalled();
  });

  it('opens the inspector when a translation starts', async () => {
    renderWorkspace({ isTranslating: true, progress: 25 });

    expect(screen.getByRole('button', { name: '翻译助手' })).toHaveAttribute(
      'aria-expanded',
      'true'
    );
    expect(await screen.findByRole('complementary', { name: 'AI workspace' })).toBeInTheDocument();
  });
});
