import { act, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryManager } from '../../components/MemoryManager';
import { TermLibraryManager } from '../../components/TermLibraryManager';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { TranslationMemorySnapshot } from '../../types/generated/TranslationMemorySnapshot';
import { buildMemoryKey } from '../../utils/translationMemory';
import i18n from '../../i18n/config';

const mocks = vi.hoisted(() => ({
  memory: null as TranslationMemorySnapshot | null,
  save: vi.fn(),
  add: vi.fn(),
  remove: vi.fn(),
  mutate: vi.fn(),
  readSnapshot: vi.fn(),
}));
vi.mock('../../hooks/useTranslationMemory', () => ({
  useTranslationMemory: () => ({
    tm: mocks.memory,
    readSnapshot: mocks.readSnapshot,
    mutate: mocks.mutate,
  }),
}));
vi.mock('../../hooks/useLanguage', () => ({
  useSupportedLanguages: () => ({
    languages: [
      { code: 'en', display_name: 'English', english_name: 'English' },
      { code: 'fr', display_name: 'Français', english_name: 'French' },
      { code: 'ja', display_name: '日本語', english_name: 'Japanese' },
    ],
  }),
}));
vi.mock('../../hooks/useConfig', () => ({ useActiveAIConfig: () => ({ activeAIConfig: null }) }));
vi.mock('../../store', () => ({
  useTargetLanguage: () => 'fr',
  useStatsStore: { getState: () => ({ cumulativeStats: {}, setCumulativeStats: vi.fn() }) },
}));
vi.mock('../../services/termCommands', () => ({
  translationMemoryCommands: { save: mocks.save },
  termLibraryCommands: { addTerm: mocks.add, removeTerm: mocks.remove },
}));
vi.mock('../../hooks/useTermLibrary', () => ({
  useTermLibrary: () => ({
    refresh: mocks.mutate,
    mutate: mocks.mutate,
    termLibrary: {
      revision: 1,
      metadata: { total_terms: 2, terms_at_last_summary: 0 },
      terms: [
        {
          source: 'Open',
          user_translation: 'Open EN',
          ai_translation: 'AI EN',
          language: 'en',
          context: 'en-menu',
          frequency: 1,
          created_at: '2026-10-03T00:00:00Z',
        },
        {
          source: 'Open',
          user_translation: 'Ouvrir FR',
          ai_translation: 'AI FR',
          language: 'fr',
          context: 'fr-menu',
          frequency: 1,
          created_at: '2026-10-03T00:00:00Z',
        },
      ],
    },
  }),
}));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.readSnapshot.mockImplementation(async () => mocks.memory);
  mocks.memory = {
    revision: 1,
    content_base: 'before',
    memory: { [buildMemoryKey('Open', 'menu', 'fr')]: 'Before' },
    stats: { total_entries: 1, hits: 3, misses: 1 },
    last_updated: '2026-10-03T00:00:00Z',
  };
});

it('preserves manager drafts and their original revision when background memory changes', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  const view = renderWithProviders(<MemoryManager visible onClose={onClose} />);
  const input = await screen.findByDisplayValue('Before');
  await user.clear(input);
  await user.type(input, 'Human draft');
  mocks.memory = {
    ...mocks.memory!,
    revision: 2,
    content_base: 'background',
    memory: { [buildMemoryKey('Open', 'menu', 'fr')]: 'Background change' },
  };
  view.rerender(<MemoryManager visible onClose={onClose} />);
  expect(screen.getByDisplayValue('Human draft')).toBeInTheDocument();
  mocks.save.mockRejectedValueOnce(new Error('revision conflict'));
  await user.click(screen.getByRole('button', { name: /保.*存/ }));
  await waitFor(() => expect(mocks.save).toHaveBeenCalledOnce());
  expect(mocks.save.mock.calls[0][0].revision).toBe(1);
  expect(mocks.save.mock.calls[0][0].content_base).toBe('before');
  expect(mocks.save.mock.calls[0][0].memory[buildMemoryKey('Open', 'menu', 'fr')]).toBe(
    'Human draft'
  );
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Human draft')).toBeInTheDocument();
}, 15000);

function cancelButton(dialog: HTMLElement) {
  return within(dialog).getByRole('button', { name: /取\s*消|cancel/i });
}

async function findDiscardDialog() {
  const description = await screen.findByText(i18n.t('libraryDraft.discardDescription'));
  return description.closest<HTMLElement>('[role="dialog"]')!;
}

it('asks before closing a dirty memory draft and keeps it when cancelled', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  renderWithProviders(<MemoryManager visible onClose={onClose} />);
  const input = await screen.findByDisplayValue('Before');
  const dialog = input.closest<HTMLElement>('[role="dialog"]')!;
  await user.clear(input);
  await user.paste('Draft');
  await user.click(cancelButton(dialog));

  const confirmation = await findDiscardDialog();
  expect(onClose).not.toHaveBeenCalled();
  await user.click(cancelButton(confirmation));
  expect(onClose).not.toHaveBeenCalled();
  expect(screen.getByDisplayValue('Draft')).toBeInTheDocument();
}, 10000);

it('discards a dirty memory draft only after confirmation', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  renderWithProviders(<MemoryManager visible onClose={onClose} />);
  const input = await screen.findByDisplayValue('Before');
  const dialog = input.closest<HTMLElement>('[role="dialog"]')!;
  await user.clear(input);
  await user.paste('Draft');
  await user.click(cancelButton(dialog));
  const confirmation = await findDiscardDialog();
  expect(onClose).not.toHaveBeenCalled();
  await user.click(within(confirmation).getByRole('button', { name: i18n.t('document.discard') }));
  expect(onClose).toHaveBeenCalledOnce();
}, 10000);

it('closes a clean memory manager without a discard prompt', async () => {
  const user = userEvent.setup();
  const onClose = vi.fn();
  renderWithProviders(<MemoryManager visible onClose={onClose} />);
  const input = await screen.findByDisplayValue('Before');
  await user.click(cancelButton(input.closest<HTMLElement>('[role="dialog"]')!));
  expect(onClose).toHaveBeenCalledOnce();
}, 10000);

it('edits a same-source term only in the selected language and context', async () => {
  const user = userEvent.setup();
  mocks.add.mockResolvedValue(undefined);
  renderWithProviders(<TermLibraryManager visible onClose={vi.fn()} />);
  const cell = await screen.findByText('Ouvrir FR');
  const row = cell.closest('tr');
  expect(row).not.toBeNull();
  await user.click(within(row!).getByRole('button', { name: '编辑' }));
  const input = within(row!).getByRole('textbox');
  await user.clear(input);
  await user.paste('French revision');
  await user.click(within(row!).getByRole('button', { name: /保.*存/ }));
  await waitFor(() =>
    expect(mocks.add).toHaveBeenCalledWith({
      source: 'Open',
      userTranslation: 'French revision',
      aiTranslation: 'AI FR',
      language: 'fr',
      context: 'fr-menu',
      expectedRevision: 1,
    })
  );
  expect(screen.queryByText('Open EN')).not.toBeInTheDocument();
}, 15000);

it('filters memory entries to the current language and can show all languages', async () => {
  const user = userEvent.setup();
  mocks.memory = {
    ...mocks.memory!,
    memory: {
      [buildMemoryKey('Open', 'menu', 'fr')]: 'Ouvrir FR',
      [buildMemoryKey('Open', 'menu', 'ja')]: '開く',
    },
  };
  renderWithProviders(<MemoryManager visible onClose={vi.fn()} />);
  expect(await screen.findByDisplayValue('Ouvrir FR')).toBeInTheDocument();
  expect(screen.queryByDisplayValue('開く')).not.toBeInTheDocument();
  await user.click(screen.getByRole('checkbox'));
  expect(await screen.findByDisplayValue('開く')).toBeInTheDocument();
});

it('updates open library dialogs on language change without losing memory edits', async () => {
  const user = userEvent.setup();
  const memoryView = renderWithProviders(<MemoryManager visible onClose={vi.fn()} />);
  const input = await screen.findByDisplayValue('Before');
  await user.clear(input);
  await user.type(input, 'Retained draft');
  await act(async () => {
    await i18n.changeLanguage('en-US');
  });
  expect(screen.getByRole('dialog', { name: i18n.t('memoryManager.title') })).toBeInTheDocument();
  expect(screen.getByDisplayValue('Retained draft')).toBeInTheDocument();
  expect(screen.getByRole('button', { name: /Save/ })).toBeInTheDocument();
  memoryView.unmount();

  const termView = renderWithProviders(<TermLibraryManager visible onClose={vi.fn()} />);
  expect(
    screen.getByRole('dialog', { name: new RegExp(i18n.t('terms.title')) })
  ).toBeInTheDocument();
  await act(async () => {
    await i18n.changeLanguage('zh-CN');
  });
  expect(
    screen.getByRole('dialog', { name: new RegExp(i18n.t('terms.title')) })
  ).toBeInTheDocument();
  expect(screen.getByText('Ouvrir FR')).toBeInTheDocument();
  termView.unmount();
}, 15000);
