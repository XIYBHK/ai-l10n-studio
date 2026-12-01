import { act, renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { SWRConfig } from 'swr';
import { useMemoryManagerDraft } from '../../hooks/useMemoryManagerDraft';
import { useTranslationMemory } from '../../hooks/useTranslationMemory';
import i18n from '../../i18n/config';
import type { TranslationMemorySnapshot } from '../../types/generated/TranslationMemorySnapshot';
import { buildMemoryKey } from '../../utils/translationMemory';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  saveFile: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  getMemory: vi.fn(),
  saveMemory: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open, save: mocks.saveFile }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: mocks.readTextFile,
  writeTextFile: mocks.writeTextFile,
}));
vi.mock('../../services/termCommands', () => ({
  translationMemoryCommands: { get: mocks.getMemory, save: mocks.saveMemory },
}));

it('keeps imported entries as a draft, exports them and saves against the original revision', async () => {
  const originalKey = buildMemoryKey('Open', 'menu', 'fr');
  const importedKey = buildMemoryKey('Save', null, 'fr');
  const original: TranslationMemorySnapshot = {
    content_base: 'original',
    revision: 7,
    memory: { [originalKey]: 'Ouvrir' },
    stats: { total_entries: 1, hits: 3, misses: 2 },
    last_updated: '2026-10-03T00:00:00Z',
  };
  const imported = {
    revision: 99,
    memory: { [importedKey]: 'Enregistrer' },
    stats: original.stats,
    last_updated: original.last_updated,
  };
  mocks.open.mockResolvedValue('import.json');
  mocks.readTextFile.mockResolvedValue(JSON.stringify(imported));
  mocks.saveFile.mockResolvedValue('export.json');
  const onClose = vi.fn();
  const mutate = vi.fn();
  const readSnapshot = vi.fn().mockResolvedValue(original);
  const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
  const t = i18n.getFixedT('en-US');

  const { result, rerender } = renderHook(
    ({ tm }) =>
      useMemoryManagerDraft({
        visible: true,
        onClose,
        targetLanguage: 'fr',
        source: { tm, readSnapshot, mutate },
        t,
        message,
      }),
    { initialProps: { tm: original } }
  );
  await waitFor(() => expect(result.current.ready).toBe(true));
  await act(() => result.current.handleImport());
  expect(result.current.dirty).toBe(true);
  expect(mocks.saveMemory).not.toHaveBeenCalled();
  expect(onClose).not.toHaveBeenCalled();

  rerender({ tm: { ...original, revision: 8, memory: { [originalKey]: 'Actualisé' } } });
  expect(result.current.memories).toMatchObject([{ source: 'Save', target: 'Enregistrer' }]);
  await act(() => result.current.handleExport());
  expect(mocks.writeTextFile).toHaveBeenCalledWith('export.json', expect.any(String));
  expect(JSON.parse(mocks.writeTextFile.mock.calls[0][1])).toMatchObject({
    revision: 0,
    memory: imported.memory,
    stats: { total_entries: 1, hits: 0, misses: 0 },
  });
  expect(JSON.parse(mocks.writeTextFile.mock.calls[0][1])).not.toHaveProperty('content_base');
  expect(mocks.saveMemory).not.toHaveBeenCalled();

  await act(() => result.current.handleSave());
  expect(mocks.saveMemory).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: 7,
      content_base: 'original',
      memory: imported.memory,
      stats: original.stats,
    })
  );
  expect(onClose).toHaveBeenCalledOnce();
  expect(message.error).not.toHaveBeenCalled();
});

const alpha = buildMemoryKey('Alpha', null, 'fr');
const beta = buildMemoryKey('Beta', null, 'fr');
const original: TranslationMemorySnapshot = {
  revision: 7,
  content_base: 'original',
  memory: { [alpha]: 'OLD', [beta]: 'ONE' },
  stats: { total_entries: 2, hits: 0, misses: 0 },
  last_updated: '2026-10-03T00:00:00Z',
};
const external = {
  ...original,
  content_base: 'external',
  memory: { [alpha]: 'NEW', [beta]: 'ONE' },
};

function renderManager() {
  const onClose = vi.fn();
  const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
  const t = i18n.getFixedT('en-US');
  mocks.getMemory.mockResolvedValue(original);
  const hook = renderHook(
    ({ visible }) => {
      const source = useTranslationMemory();
      const manager = useMemoryManagerDraft({
        visible,
        onClose,
        targetLanguage: 'fr',
        source,
        t,
        message,
      });
      return { ...manager, refresh: source.refresh };
    },
    {
      initialProps: { visible: true },
      wrapper: ({ children }: { children: ReactNode }) =>
        createElement(SWRConfig, { value: { provider: () => new Map() } }, children),
    }
  );
  return { ...hook, onClose, message };
}

it('adopts same-revision external edits when reopening a clean memory draft', async () => {
  const { result, rerender, onClose } = renderManager();
  await waitFor(() => expect(result.current.memories[0]?.target).toBe('OLD'));
  rerender({ visible: false });
  let finishRead!: (snapshot: TranslationMemorySnapshot) => void;
  mocks.getMemory.mockReturnValueOnce(
    new Promise<TranslationMemorySnapshot>((resolve) => {
      finishRead = resolve;
    })
  );
  rerender({ visible: true });
  expect(result.current.ready).toBe(false);
  expect(result.current.memories).toEqual([]);
  act(() => {
    result.current.setNewSource('Early');
    result.current.setNewTarget('Too soon');
  });
  act(() => {
    result.current.handleEdit('1', 'target', 'Premature edit');
    result.current.handleAdd();
  });
  await act(() => result.current.handleImport());
  await act(() => result.current.handleSave());
  expect(result.current.dirty).toBe(false);
  expect(mocks.open).not.toHaveBeenCalled();
  expect(mocks.saveMemory).not.toHaveBeenCalled();
  // Another mutation now owns the SWR cache. Our open must still use its own IPC result.
  let finishCompeting!: (snapshot: TranslationMemorySnapshot) => void;
  const competing = new Promise<TranslationMemorySnapshot>((resolve) => {
    finishCompeting = resolve;
  });
  act(() => {
    void result.current.refresh(competing, false);
  });
  await act(async () => finishRead(external));
  await waitFor(() => expect(result.current.memories[0]?.target).toBe('NEW'));
  expect(result.current.dirty).toBe(false);
  act(() => result.current.handleEdit(result.current.memories[1].key, 'target', 'TWO'));
  await act(async () => finishCompeting(external));
  await act(() => result.current.handleSave());
  expect(mocks.saveMemory).toHaveBeenCalledWith(
    expect.objectContaining({
      revision: 7,
      content_base: 'external',
      memory: { [alpha]: 'NEW', [beta]: 'TWO' },
    })
  );
  expect(onClose).toHaveBeenCalledOnce();
});

it('does not unlock a later opening when a superseded read resolves or its own read fails', async () => {
  const { result, rerender } = renderManager();
  await waitFor(() => expect(result.current.ready).toBe(true));
  let finishOlder!: (snapshot: TranslationMemorySnapshot) => void;
  let failLatest!: (error: Error) => void;
  mocks.getMemory
    .mockReturnValueOnce(
      new Promise<TranslationMemorySnapshot>((resolve) => {
        finishOlder = resolve;
      })
    )
    .mockReturnValueOnce(
      new Promise<TranslationMemorySnapshot>((_resolve, reject) => {
        failLatest = reject;
      })
    );
  rerender({ visible: false });
  rerender({ visible: true });
  rerender({ visible: false });
  rerender({ visible: true });
  await act(async () => finishOlder(original));
  expect(result.current.ready).toBe(false);
  expect(result.current.loading).toBe(true);
  await act(async () => failLatest(new Error('Read failed')));
  expect(result.current.ready).toBe(false);
  expect(result.current.loading).toBe(false);
  act(() => result.current.handleEdit('0', 'target', 'Do not use cached data'));
  await act(() => result.current.handleClearAll());
  expect(result.current.dirty).toBe(false);
  expect(mocks.saveMemory).not.toHaveBeenCalled();
});

it('keeps the original content base for dirty saves and clears after a same-revision refresh', async () => {
  const { result, onClose, message } = renderManager();
  await waitFor(() => expect(result.current.memories[0]?.target).toBe('OLD'));
  act(() => {
    result.current.handleEdit(result.current.memories[1].key, 'target', 'TWO');
    result.current.setNewSource('Pending input');
  });
  mocks.getMemory.mockResolvedValue(external);
  await act(async () => {
    expect(await result.current.refresh()).toEqual(external);
  });
  expect(result.current.memories.map((entry) => entry.target)).toEqual(['OLD', 'TWO']);
  expect(result.current.newSource).toBe('Pending input');
  const conflict = 'same revision, changed contents';
  mocks.saveMemory.mockRejectedValueOnce(conflict).mockRejectedValueOnce(conflict);
  await act(() => result.current.handleSave());
  await act(() => result.current.handleClearAll());
  expect(mocks.saveMemory).toHaveBeenNthCalledWith(
    1,
    expect.objectContaining({
      content_base: 'original',
      revision: 7,
      memory: { [alpha]: 'OLD', [beta]: 'TWO' },
    })
  );
  expect(mocks.saveMemory).toHaveBeenNthCalledWith(
    2,
    expect.objectContaining({ content_base: 'original', revision: 7, memory: {} })
  );
  expect(message.error).toHaveBeenNthCalledWith(1, expect.stringContaining(conflict));
  expect(message.error).toHaveBeenNthCalledWith(2, expect.stringContaining(conflict));
  expect(result.current.dirty).toBe(true);
  expect(result.current.memories[1].target).toBe('TWO');
  expect(onClose).not.toHaveBeenCalled();
  mocks.saveFile.mockResolvedValue('draft-backup.json');
  await act(() => result.current.handleExport());
  const exported = JSON.parse(mocks.writeTextFile.mock.calls[0][1]);
  expect(exported.memory).toEqual({ [alpha]: 'OLD', [beta]: 'TWO' });
  expect(exported).not.toHaveProperty('content_base');
});
