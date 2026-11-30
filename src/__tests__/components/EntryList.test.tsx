import userEvent from '@testing-library/user-event';
import { act, screen, within } from '@testing-library/react';
import { renderWithProviders } from '../../test/renderWithProviders';
import { EntryList } from '../../components/EntryList';
import { useTranslationStore } from '../../store/useTranslationStore';
import type { POEntry } from '../../types/tauri';
import i18n from '../../i18n/config';

const { renderText } = vi.hoisted(() => ({ renderText: vi.fn() }));
vi.mock('../../components/TruncatedText', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../components/TruncatedText')>();
  return {
    ...actual,
    TruncatedText: (props: React.ComponentProps<typeof actual.TruncatedText>) => {
      renderText(props.text);
      return <actual.TruncatedText {...props} />;
    },
  };
});

vi.mock('@tanstack/react-virtual', () => ({
  useVirtualizer: vi.fn(({ count }: { count: number }) => ({
    getTotalSize: () => count * 80,
    getVirtualItems: () =>
      Array.from({ length: count }, (_, index) => ({
        index,
        size: 80,
        start: index * 80,
      })),
    scrollToIndex: vi.fn(),
  })),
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
  msgid: '',
  msgstr: '',
  line_start: 1,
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

describe('EntryList', () => {
  beforeEach(() => {
    useTranslationStore.getState().reset();
    useTranslationStore.getState().setEntries(entries);
  });

  it('skips row renders during draft edits and only redraws the row whose selection changes', async () => {
    const user = userEvent.setup();
    const translated = ['Alpha item', 'Beta item', 'Gamma item'].map((msgid) =>
      createEntry({ msgid, msgstr: msgid + ' translated' })
    );
    useTranslationStore.getState().setEntries(translated);
    renderWithProviders(
      <EntryList
        entries={translated}
        currentEntry={translated[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onConfirmEntries={async () => {}}
      />
    );
    const second = screen.getByText('Beta item');
    renderText.mockClear();
    act(() => useTranslationStore.getState().setDraft(0, null, 'draft text'));
    expect(renderText).not.toHaveBeenCalled();
    await user.click(second);
    expect(renderText).toHaveBeenCalledWith('Beta item');
    expect(renderText).not.toHaveBeenCalledWith('Alpha item');
    expect(renderText).not.toHaveBeenCalledWith('Gamma item');
  });

  it.each([
    ['zh-CN', '暂无未翻译条目', '待确认', '暂无待确认译文', '已翻译', '暂无已翻译条目'],
    [
      'en-US',
      'No untranslated entries',
      'Review',
      'Nothing to review',
      'Done',
      'No translated entries yet',
    ],
  ])(
    'localizes every empty status group in %s',
    async (language, pending, reviewFilter, review, doneFilter, done) => {
      await i18n.changeLanguage(language);
      try {
        const user = userEvent.setup();
        const completed = [createEntry({ msgid: 'Settings', msgstr: '设置' })];
        const { rerender, container } = renderWithProviders(
          <EntryList
            entries={completed}
            currentEntry={null}
            isTranslating={false}
            progress={0}
            onEntrySelect={vi.fn()}
            onTranslateSelected={vi.fn()}
          />
        );
        expect(screen.getByText(pending)).toBeInTheDocument();
        await user.click(screen.getByText(reviewFilter, { selector: 'span' }));
        expect(screen.getByText(review)).toBeInTheDocument();
        await user.click(screen.getByText(doneFilter, { selector: 'span' }));
        rerender(
          <EntryList
            entries={[createEntry({ msgid: 'Settings' })]}
            currentEntry={null}
            isTranslating={false}
            progress={0}
            onEntrySelect={vi.fn()}
            onTranslateSelected={vi.fn()}
          />
        );
        expect(screen.getByText(done)).toBeInTheDocument();
        expect(container.textContent).not.toContain('emptyState.');
      } finally {
        await i18n.changeLanguage('zh-CN');
      }
    }
  );

  it('localizes compact status filters and row descriptions in English', async () => {
    await i18n.changeLanguage('en-US');
    try {
      const user = userEvent.setup();
      renderWithProviders(
        <EntryList
          entries={entries}
          currentEntry={entries[0]}
          isTranslating={false}
          progress={0}
          onEntrySelect={vi.fn()}
          onTranslateSelected={vi.fn()}
        />
      );
      expect(screen.getByText('Pending')).toBeInTheDocument();
      expect(screen.getByRole('listitem', { name: 'Item 1: Untranslated' })).toBeInTheDocument();
      await user.click(screen.getByText('Review'));
      expect(screen.getByRole('listitem', { name: 'Item 2: Needs Review' })).toBeInTheDocument();
      await user.click(screen.getByText('Open project'));
      expect(screen.getByRole('group', { name: 'Batch actions' })).toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: /Confirm selected entry \(1 item\)/ })
      ).toBeInTheDocument();
    } finally {
      await i18n.changeLanguage('zh-CN');
    }
  });

  it('hides obsolete rows and clears selection when the same file is reopened', async () => {
    const user = userEvent.setup();
    const allEntries = [...entries, createEntry({ msgid: 'Obsolete text', obsolete: true })];
    const document = { header: null, metadata: {}, metadata_is_fuzzy: false, entries: allEntries };
    useTranslationStore.getState().setDocument(document, 'same.po');
    renderWithProviders(
      <EntryList
        entries={allEntries}
        currentEntry={allEntries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onTranslateSelected={vi.fn()}
      />
    );
    expect(screen.queryByText('Obsolete text')).not.toBeInTheDocument();
    await user.click(screen.getByText('Save file'));
    expect(screen.getByRole('button', { name: /翻译选中/ })).toBeInTheDocument();
    act(() => useTranslationStore.getState().setDocument(document, 'same.po'));
    expect(screen.queryByRole('button', { name: /翻译选中/ })).not.toBeInTheDocument();
  });

  it('groups entries and submits selected untranslated entries for translation', async () => {
    const user = userEvent.setup();
    const onEntrySelect = vi.fn();
    const onTranslateSelected = vi.fn();

    renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={onEntrySelect}
        onTranslateSelected={onTranslateSelected}
      />
    );

    expect(screen.getByText('Save file')).toBeInTheDocument();
    expect(screen.queryByText('Open project')).not.toBeInTheDocument();
    await user.click(screen.getByText('待确认', { selector: 'span' }));
    expect(screen.getByText('Open project')).toBeInTheDocument();
    await user.click(screen.getByText('已翻译', { selector: 'span' }));
    expect(screen.getByText('Close window')).toBeInTheDocument();
    await user.click(screen.getByText('未翻译', { selector: 'span' }));

    await user.click(screen.getByText('Save file'));
    expect(onEntrySelect).toHaveBeenCalledWith(entries[0]);

    await user.click(screen.getByRole('button', { name: /翻译选中/ }));
    expect(onTranslateSelected).toHaveBeenCalledWith([0]);
  });

  it('confirms selected review entries through the store action', async () => {
    const user = userEvent.setup();

    renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[1]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onContextualRefine={vi.fn()}
        onConfirmEntries={async (indices) => {
          indices.forEach((index) =>
            useTranslationStore.getState().updateEntry(index, { needsReview: false })
          );
        }}
      />
    );

    await user.click(screen.getByText('Open project'));
    await user.click(screen.getByRole('button', { name: /确认选中条目/ }));

    expect(useTranslationStore.getState().entries[1].needsReview).toBe(false);
  });

  it('submits selected review entries for contextual refine', async () => {
    const user = userEvent.setup();
    const onContextualRefine = vi.fn();

    renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[1]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onContextualRefine={onContextualRefine}
      />
    );

    await user.click(screen.getByText('Open project'));

    const selectionActions = screen.getByRole('group', { name: '批量操作' });
    await user.click(within(selectionActions).getByRole('button', { name: /重新翻译选中/ }));

    expect(onContextualRefine).toHaveBeenCalledWith([1]);
  });

  it('keeps the migrated current entry selected after removing translations', async () => {
    const user = userEvent.setup();
    const { rerender } = renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[2]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onTranslateSelected={vi.fn()}
      />
    );

    await user.click(screen.getByLabelText(/已翻译: 1/));
    await user.click(screen.getByText('Close window'));
    await user.click(screen.getByRole('button', { name: /移除所有已翻译/ }));

    const updatedEntries = useTranslationStore.getState().entries;
    rerender(
      <EntryList
        entries={updatedEntries}
        currentEntry={updatedEntries[2]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
        onTranslateSelected={vi.fn()}
      />
    );

    const migrated = screen.getByRole('listitem', { name: /已选中/ });
    expect(migrated).toHaveAttribute('aria-selected', 'true');
    const list = screen.getByRole('region', { name: i18n.t('entryList.title') });
    list.focus();
    expect(list).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(
      screen.getAllByRole('listitem').find((item) => item.textContent?.includes('Close window'))
    ).toHaveAttribute('aria-selected', 'false');
  });

  it('syncs store navigation to one selected row across status groups', () => {
    const view = renderWithProviders(
      <EntryList
        entries={entries}
        currentEntry={entries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );

    act(() => useTranslationStore.getState().nextEntry());
    view.rerender(
      <EntryList
        entries={entries}
        currentEntry={useTranslationStore.getState().currentEntry}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );
    expect(screen.getByRole('listitem')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('region', { name: /待确认列表/ })).toBeInTheDocument();

    act(() => useTranslationStore.getState().nextEntry());
    view.rerender(
      <EntryList
        entries={entries}
        currentEntry={useTranslationStore.getState().currentEntry}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );
    expect(screen.getByRole('listitem')).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('region', { name: /已翻译列表/ })).toBeInTheDocument();
  });

  it('preserves Ctrl/Shift multi-selection until Escape clears it', async () => {
    const user = userEvent.setup();
    const moreEntries = [...entries, createEntry({ msgid: 'Print file', line_start: 40 })];
    renderWithProviders(
      <EntryList
        entries={moreEntries}
        currentEntry={moreEntries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );
    await user.click(screen.getByText('Save file'));
    await user.keyboard('{Control>}');
    await user.click(screen.getByText('Print file'));
    await user.keyboard('{/Control}');
    expect(screen.getByText(/已选 2/)).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(
      screen
        .getAllByRole('listitem')
        .every((item) => item.getAttribute('aria-selected') === 'false')
    ).toBe(true);
  });

  it('keeps multi-selection when the current entry content is updated at the same index', async () => {
    const user = userEvent.setup();
    const moreEntries = [...entries, createEntry({ msgid: 'Print file', line_start: 40 })];
    const view = renderWithProviders(
      <EntryList
        entries={moreEntries}
        currentEntry={moreEntries[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );
    await user.click(screen.getByText('Save file'));
    await user.keyboard('{Control>}');
    await user.click(screen.getByText('Print file'));
    await user.keyboard('{/Control}');
    const updated = moreEntries.map((entry, index) =>
      index === 0 ? { ...entry, translator_comments: 'Draft note' } : entry
    );
    view.rerender(
      <EntryList
        entries={updated}
        currentEntry={updated[0]}
        isTranslating={false}
        progress={0}
        onEntrySelect={vi.fn()}
      />
    );
    expect(screen.getByText(/已选 2/)).toBeInTheDocument();
  });
});
