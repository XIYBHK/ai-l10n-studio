import { useCallback, useRef, useState } from 'react';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ConfigProvider } from 'antd';
import {
  CommandPalette,
  useCommandPaletteShortcut,
  WorkspaceCommandContext,
  type WorkspaceLibrary,
} from '../../components/CommandPalette';
import { EntryList } from '../../components/EntryList';
import { MenuBar } from '../../components/MenuBar';
import { useTranslationStore } from '../../store/useTranslationStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import type { POEntry } from '../../types/tauri';

const { scrollToIndex } = vi.hoisted(() => ({ scrollToIndex: vi.fn() }));

vi.mock('@tanstack/react-virtual', () => {
  const virtualizer = { getTotalSize: () => 0, getVirtualItems: () => [], scrollToIndex };
  return { useVirtualizer: () => virtualizer };
});

vi.mock('../../hooks/useConfig', () => ({
  useActiveAIConfig: () => ({ activeAIConfig: { model: 'test-model' } }),
}));

vi.mock('../../components/MemoryManager', () => ({
  MemoryManager: ({ visible, onClose }: { visible: boolean; onClose: () => void }) =>
    visible ? (
      <section role="dialog" aria-label="Memory manager">
        <button type="button" onClick={onClose}>
          Close memory manager
        </button>
      </section>
    ) : null,
}));

function createEntry(overrides: Partial<POEntry> = {}): POEntry {
  return {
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
    msgid: 'Open',
    msgstr: '',
    line_start: 1,
    ...overrides,
  };
}

function setup() {
  const onImport = vi.fn();
  const onSettings = vi.fn();
  const onSelect = vi.fn();
  function Harness() {
    const [open, setOpen] = useState(false);
    const show = useCallback(() => setOpen(true), []);
    useCommandPaletteShortcut(show);
    return (
      <>
        <label>
          Editor draft
          <textarea defaultValue="Unmodified draft" />
        </label>
        <button type="button" onClick={show}>
          Open palette
        </button>
        <section role="dialog" aria-modal="false" aria-label="Non-modal assistant">
          <button type="button">Assistant control</button>
        </section>
        <CommandPalette
          open={open}
          onClose={() => setOpen(false)}
          commands={[
            { id: 'import', label: 'Import file', execute: onImport },
            { id: 'settings', label: 'Open settings', execute: onSettings },
          ]}
          onEntrySelect={onSelect}
        />
      </>
    );
  }
  renderWithProviders(
    <ConfigProvider theme={{ token: { motion: false } }}>
      <Harness />
    </ConfigProvider>
  );
  return { user: userEvent.setup(), onImport, onSettings, onSelect };
}

async function searchBox() {
  const input = await screen.findByLabelText('搜索命令或条目', { selector: '[role="combobox"]' });
  await waitFor(() => expect(input).toHaveFocus());
  return input;
}

describe('CommandPalette', () => {
  beforeEach(() => useTranslationStore.getState().reset());

  it('opens from a focused draft with Ctrl+K or Cmd+K, then restores focus on Escape', async () => {
    const { user } = setup();
    const draft = screen.getByRole('textbox', { name: 'Editor draft' });
    await user.click(draft);
    for (const modifier of ['Control', 'Meta']) {
      await user.keyboard(`{${modifier}>}k{/${modifier}}`);
      const input = await searchBox();
      await waitFor(() => expect(input).toHaveFocus());
      await user.keyboard('{Escape}');
      await waitFor(() => {
        expect(screen.queryByRole('dialog', { name: '全局命令' })).not.toBeInTheDocument();
        expect(draft).toHaveFocus();
      });
    }
    expect(draft).toHaveValue('Unmodified draft');
  });

  it('opens from the button and closes when its overlay is clicked', async () => {
    const { user } = setup();
    const trigger = screen.getByRole('button', { name: 'Open palette' });
    await user.click(trigger);
    const dialog = await screen.findByRole('dialog', { name: '全局命令' });
    const overlay = dialog.closest('.ant-modal-wrap');
    expect(overlay).toBeInstanceOf(HTMLElement);
    await user.click(overlay!);
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '全局命令' })).not.toBeInTheDocument()
    );
    expect(trigger).toHaveFocus();
  });

  it('moves the active result up and down, wraps, and runs the selected command with Enter', async () => {
    const { user, onImport, onSettings } = setup();
    await user.keyboard('{Control>}k{/Control}');
    const input = await searchBox();
    const importOption = screen.getByRole('option', { name: 'Import file' });
    const settingsOption = screen.getByRole('option', { name: 'Open settings' });
    expect(importOption).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowUp}');
    expect(input).toHaveAttribute('aria-activedescendant', settingsOption.id);
    await user.keyboard('{ArrowDown}');
    expect(importOption).toHaveAttribute('aria-selected', 'true');
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(onSettings).toHaveBeenCalledOnce());
    expect(onImport).not.toHaveBeenCalled();
    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '全局命令' })).not.toBeInTheDocument()
    );
  });

  it('opens over a non-modal assistant and closes even when focus is on the dialog root', async () => {
    const { user } = setup();
    const control = screen.getByRole('button', { name: 'Assistant control' });
    await user.click(control);
    await user.keyboard('{Control>}k{/Control}');
    await searchBox();
    const dialog = screen.getByRole('dialog', { name: '全局命令' });
    dialog.focus();
    expect(dialog).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => {
      expect(dialog).not.toBeInTheDocument();
      expect(control).toHaveFocus();
    });
  });

  it('matches current translation, original text and context case-insensitively and caps entries at 20', async () => {
    const entries = [
      createEntry({ msgid: 'Hidden NEEDLE', obsolete: true }),
      createEntry({ msgid: 'Needle in source' }),
      createEntry({ msgid: 'Current draft here', msgstr: 'Old translation' }),
      createEntry({ msgid: 'Context match', msgctxt: 'needle context' }),
      ...Array.from({ length: 25 }, (_, i) => createEntry({ msgid: 'Needle ' + i })),
    ];
    const state = useTranslationStore.getState();
    state.setEntries(entries);
    state.setDraft(2, null, 'New Needle in draft');
    const { user, onSelect } = setup();
    await user.keyboard('{Control>}k{/Control}');
    const input = await searchBox();
    await user.type(input, 'nEeDlE');
    const group = await screen.findByRole('group', { name: '条目直达' });
    expect(within(group).getAllByRole('option')).toHaveLength(20);
    expect(within(group).queryByText('Hidden NEEDLE')).not.toBeInTheDocument();
    expect(within(group).getByText('Needle in source')).toBeInTheDocument();
    expect(within(group).getByText('New Needle in draft')).toBeInTheDocument();
    expect(within(group).getByText('needle context')).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Open settings' })).not.toBeInTheDocument();
    await user.keyboard('{ArrowDown}{Enter}');
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(2, entries[2]));
  });

  it('can browse just QA anomalies and clear that filter without changing the document', async () => {
    const entries = [
      createEntry({ msgid: 'Save {name}', msgstr: '保存' }),
      createEntry({ msgid: 'Open {name}', msgstr: '打开 {name}' }),
    ];
    useTranslationStore.getState().setEntries(entries);
    const { user, onSelect } = setup();
    await user.keyboard('{Control>}k{/Control}');
    const input = await searchBox();
    await user.type(input, 'QA');
    await user.click(await screen.findByRole('option', { name: '仅看 QA 异常条目' }));
    const anomalyGroup = await screen.findByRole('group', { name: 'QA 异常条目' });
    expect(within(anomalyGroup).getAllByRole('option')).toHaveLength(1);
    expect(within(anomalyGroup).getByText('Save {name}')).toBeInTheDocument();
    await user.click(screen.getByRole('option', { name: '清除 QA 筛选' }));
    expect(screen.queryByRole('group', { name: 'QA 异常条目' })).not.toBeInTheDocument();
    expect(onSelect).not.toHaveBeenCalled();
    expect(useTranslationStore.getState().entries).toEqual(entries);
  });

  function setupMenu(entries: POEntry[], showEntryList = false) {
    useTranslationStore.getState().setEntries(entries);
    const toggle = vi.fn();
    const onStart = vi.fn();
    const onStop = vi.fn();
    function MenuHarness() {
      const toggleAssistant = useRef(toggle);
      const openLibrary = useRef<((library: WorkspaceLibrary) => void) | null>(null);
      const revealCurrentEntry = useRef<(() => void) | null>(null);
      const [running, setRunning] = useState(false);
      const currentEntry = useTranslationStore((state) => state.currentEntry);
      return (
        <WorkspaceCommandContext.Provider
          value={{ toggleAssistant, openLibrary, revealCurrentEntry }}
        >
          <MenuBar
            onSaveDraftCopy={vi.fn()}
            hasEntries={entries.length > 0}
            onOpenFile={vi.fn()}
            onSaveFile={vi.fn()}
            onSaveAsFile={vi.fn()}
            onTranslateAll={() => {
              onStart();
              setRunning(true);
            }}
            onSettings={vi.fn()}
            onTargetLanguageChange={vi.fn()}
            isTranslating={running}
            onCancelTranslation={() => {
              onStop();
              setRunning(false);
            }}
          />
          {showEntryList && (
            <EntryList
              entries={entries}
              currentEntry={currentEntry}
              isTranslating={false}
              progress={0}
              onEntrySelect={useTranslationStore.getState().setCurrentEntry}
              onConfirmEntries={async () => undefined}
            />
          )}
        </WorkspaceCommandContext.Provider>
      );
    }
    renderWithProviders(
      <ConfigProvider theme={{ token: { motion: false } }}>
        <MenuHarness />
      </ConfigProvider>
    );
    const user = userEvent.setup({ skipHover: true });
    const trigger = screen.getByLabelText('全局命令', { selector: 'button' });
    const open = async () => {
      await user.click(trigger);
      return searchBox();
    };
    return { user, open, onStart, onStop, toggle };
  }

  it('routes start, stop and assistant commands through the top bar', async () => {
    const { user, open, onStart, onStop, toggle } = setupMenu([createEntry()]);
    await open();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onStart).toHaveBeenCalledOnce());
    await open();
    await user.keyboard('{Enter}');
    await waitFor(() => expect(onStop).toHaveBeenCalledOnce());

    const search = await open();
    const results = document.getElementById(search.getAttribute('aria-controls')!)!;
    await user.click(within(results).getByRole('option', { name: '展开或收起 AI 助手' }));
    await waitFor(() => expect(toggle).toHaveBeenCalledOnce());
  });

  it('selects the matching workspace entry from the top-bar panel', async () => {
    const { user, open } = setupMenu([
      createEntry({ msgid: 'Open menu' }),
      createEntry({ msgid: 'Close menu' }),
    ]);
    await open();
    await user.paste('close menu');
    await screen.findByRole('option', { name: /Close menu/ });
    await user.keyboard('{Enter}');
    await waitFor(() => expect(useTranslationStore.getState().currentIndex).toBe(1));
  });

  it('reveals the same selected entry again after switching to another status group', async () => {
    const current = createEntry({ msgid: 'Close menu', msgstr: '关闭菜单' });
    const { user, open } = setupMenu([current, createEntry({ msgid: 'Open menu' })], true);
    await user.click(screen.getByText('未翻译', { selector: 'span' }));
    expect(screen.getByRole('region', { name: /未翻译列表/ })).toBeInTheDocument();
    scrollToIndex.mockClear();

    await open();
    await user.paste('close menu');
    await screen.findByRole('option', { name: /Close menu/ });
    await user.keyboard('{Enter}');

    expect(await screen.findByRole('region', { name: /已翻译列表/ })).toBeInTheDocument();
    await waitFor(() => expect(scrollToIndex).toHaveBeenCalledWith(0, { behavior: 'auto' }));
    expect(useTranslationStore.getState().currentEntry).toBe(current);
  });

  it('opens the existing memory manager before any file is loaded', async () => {
    const { user, open } = setupMenu([]);
    await open();
    await user.click(screen.getByRole('option', { name: '打开记忆库' }));
    const manager = await screen.findByRole(
      'dialog',
      { name: 'Memory manager' },
      { timeout: 5000 }
    );
    expect(manager).toBeInTheDocument();
    expect(screen.queryByRole('dialog', { name: '全局命令' })).not.toBeInTheDocument();
  }, 10000);
});
