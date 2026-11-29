import { act, renderHook } from '@testing-library/react';
import { useMemoryManagerDraft } from '../../hooks/useMemoryManagerDraft';
import i18n from '../../i18n/config';
import type { TranslationMemory } from '../../types/tauri';
import { buildMemoryKey } from '../../utils/translationMemory';

const mocks = vi.hoisted(() => ({
  open: vi.fn(),
  saveFile: vi.fn(),
  readTextFile: vi.fn(),
  writeTextFile: vi.fn(),
  saveMemory: vi.fn(),
}));

vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open, save: mocks.saveFile }));
vi.mock('@tauri-apps/plugin-fs', () => ({
  readTextFile: mocks.readTextFile,
  writeTextFile: mocks.writeTextFile,
}));
vi.mock('../../services/termCommands', () => ({
  translationMemoryCommands: { save: mocks.saveMemory },
}));

it('keeps imported entries as a draft, exports them and saves against the original revision', async () => {
  const originalKey = buildMemoryKey('Open', 'menu', 'fr');
  const importedKey = buildMemoryKey('Save', null, 'fr');
  const original: TranslationMemory = {
    revision: 7,
    memory: { [originalKey]: 'Ouvrir' },
    stats: { total_entries: 1, hits: 3, misses: 2 },
    last_updated: '2026-10-03T00:00:00Z',
  };
  const imported = { ...original, revision: 99, memory: { [importedKey]: 'Enregistrer' } };
  mocks.open.mockResolvedValue('import.json');
  mocks.readTextFile.mockResolvedValue(JSON.stringify(imported));
  mocks.saveFile.mockResolvedValue('export.json');
  const onClose = vi.fn();
  const mutate = vi.fn();
  const message = { success: vi.fn(), warning: vi.fn(), error: vi.fn() };
  const t = i18n.getFixedT('en-US');

  const { result, rerender } = renderHook(
    ({ tm }) =>
      useMemoryManagerDraft({
        visible: true,
        onClose,
        targetLanguage: 'fr',
        source: { tm, isLoading: false, mutate },
        t,
        message,
      }),
    { initialProps: { tm: original } }
  );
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
  expect(mocks.saveMemory).not.toHaveBeenCalled();

  await act(() => result.current.handleSave());
  expect(mocks.saveMemory).toHaveBeenCalledWith(
    expect.objectContaining({ revision: 7, memory: imported.memory, stats: original.stats })
  );
  expect(onClose).toHaveBeenCalledOnce();
  expect(message.error).not.toHaveBeenCalled();
});
