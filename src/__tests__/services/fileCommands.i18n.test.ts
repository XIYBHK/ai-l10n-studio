import i18n from '../../i18n/config';
import { mockIPC } from '@tauri-apps/api/mocks';
import { dialogCommands, localizationFileCommands } from '../../services/fileCommands';

const mocks = vi.hoisted(() => ({ open: vi.fn(), save: vi.fn() }));
vi.mock('@tauri-apps/plugin-dialog', () => ({ open: mocks.open, save: mocks.save }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.open.mockResolvedValue(null);
  mocks.save.mockResolvedValue(null);
});

afterEach(async () => {
  await i18n.changeLanguage('zh-CN');
});

it('uses the current language for native localization dialogs after each language switch', async () => {
  await i18n.changeLanguage('en-US');
  await dialogCommands.openFile();
  expect(mocks.open).toHaveBeenLastCalledWith({
    title: 'Import localization file',
    multiple: false,
    directory: false,
    filters: [
      { name: 'Localization files (PO, JSON, CSV)', extensions: ['po', 'json', 'csv'] },
      { name: 'All files', extensions: ['*'] },
    ],
  });

  await i18n.changeLanguage('zh-CN');
  await dialogCommands.saveFile();
  expect(mocks.save).toHaveBeenLastCalledWith({
    title: '保存 PO 文件',
    filters: [
      { name: 'PO 文件', extensions: ['po'] },
      { name: '所有文件', extensions: ['*'] },
    ],
  });
});

it('defaults a JSON export to the current name and keeps the JSON extension', async () => {
  await i18n.changeLanguage('en-US');
  mocks.save.mockResolvedValueOnce('C:\\output\\messages.fr');
  await expect(dialogCommands.saveFile('json', 'C:\\input\\messages.JSON')).rejects.toThrow(
    'Use the .json extension'
  );
  expect(mocks.save).toHaveBeenLastCalledWith({
    title: 'Save JSON file',
    defaultPath: 'C:\\input\\messages.JSON',
    filters: [{ name: 'JSON files', extensions: ['json'] }],
  });

  mocks.save.mockResolvedValueOnce('C:\\output\\messages');
  await expect(dialogCommands.saveFile('json')).resolves.toBe('C:\\output\\messages.json');
  expect(mocks.save).toHaveBeenLastCalledWith(
    expect.objectContaining({ defaultPath: 'messages.json' })
  );
});

it('defaults a CSV export to .csv and rejects a JSON destination', async () => {
  await i18n.changeLanguage('en-US');
  mocks.save.mockResolvedValueOnce('C:\\output\\story.json');
  await expect(dialogCommands.saveFile('csv')).rejects.toThrow('Use the .csv extension');
  expect(mocks.save).toHaveBeenLastCalledWith({
    title: 'Save CSV file',
    defaultPath: 'messages.csv',
    filters: [{ name: 'CSV files', extensions: ['csv'] }],
  });
  mocks.save.mockResolvedValueOnce('C:\\output\\story');
  await expect(dialogCommands.saveFile('csv')).resolves.toBe('C:\\output\\story.csv');
});

it('preserves legacy PO text imports and prevents writing PO contents into other formats', async () => {
  await i18n.changeLanguage('en-US');
  const document = { header: null, metadata: {}, metadata_is_fuzzy: false, entries: [] };
  const ipc = vi.fn((_command: string, _args?: unknown) => document);
  mockIPC(ipc);

  await expect(localizationFileCommands.parse('legacy.txt')).resolves.toEqual(document);
  expect(ipc).toHaveBeenCalledWith('parse_po_file', { filePath: 'legacy.txt' });
  await expect(localizationFileCommands.save('catalog.JSON', document)).rejects.toThrow(
    'Use the .po extension'
  );
  await expect(localizationFileCommands.save('catalog.CSV', document)).rejects.toThrow(
    'Use the .po extension'
  );
  expect(ipc).toHaveBeenCalledTimes(1);
});
