import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Modal, Input } from 'antd';
import { EditorPane } from '../../components/EditorPane';
import { useTranslationStore } from '../../store/useTranslationStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';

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

describe('EditorPane', () => {
  beforeEach(() => {
    useTranslationStore.getState().reset();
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
