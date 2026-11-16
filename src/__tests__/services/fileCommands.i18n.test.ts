import i18n from '../../i18n/config';
import { dialogCommands } from '../../services/fileCommands';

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

it('uses the current language for native PO dialogs after each language switch', async () => {
  await i18n.changeLanguage('en-US');
  await dialogCommands.openFile();
  expect(mocks.open).toHaveBeenLastCalledWith({
    title: 'Import PO file',
    multiple: false,
    directory: false,
    filters: [
      { name: 'PO files', extensions: ['po'] },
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
