import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MenuBar } from '../../components/MenuBar';
import { renderWithProviders } from '../../test/renderWithProviders';
import i18n from '../../i18n/config';

vi.mock('../../hooks/useConfig', () => ({ useActiveAIConfig: () => ({ activeAIConfig: {} }) }));
vi.mock('../../hooks/useLanguage', () => ({ useSupportedLanguages: () => ({ languages: [] }) }));
vi.mock('../../hooks/useTheme', () => ({
  useTheme: () => ({ isDark: true, toggleTheme: vi.fn() }),
}));

it('keeps Save As available with Shift+click without a file dropdown', async () => {
  await i18n.changeLanguage('zh-CN');
  const user = userEvent.setup();
  const save = vi.fn();
  const saveAs = vi.fn();
  renderWithProviders(
    <MenuBar
      onSaveDraftCopy={vi.fn()}
      onOpenFile={vi.fn()}
      onSaveFile={save}
      onSaveAsFile={saveAs}
      onTranslateAll={vi.fn()}
      onSettings={vi.fn()}
      isTranslating={false}
      hasEntries
      onTargetLanguageChange={vi.fn()}
    />
  );
  expect(screen.queryByRole('button', { name: /文件操作/ })).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: '保存' }));
  expect(save).toHaveBeenCalledOnce();
  await user.keyboard('{Shift>}');
  await user.click(screen.getByRole('button', { name: '保存' }));
  await user.keyboard('{/Shift}');
  expect(saveAs).toHaveBeenCalledOnce();
  expect(save).toHaveBeenCalledOnce();
});

it('keeps secondary commands in the keyboard-accessible More menu', async () => {
  await i18n.changeLanguage('zh-CN');
  const user = userEvent.setup();
  const settings = vi.fn();
  renderWithProviders(
    <MenuBar
      onSaveDraftCopy={vi.fn()}
      onOpenFile={vi.fn()}
      onSaveFile={vi.fn()}
      onSaveAsFile={vi.fn()}
      onTranslateAll={vi.fn()}
      onSettings={settings}
      onDevTools={vi.fn()}
      isTranslating={false}
      hasEntries={false}
      onTargetLanguageChange={vi.fn()}
    />
  );
  expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  screen.getByRole('button', { name: '更多操作' }).focus();
  await user.keyboard('{Enter}');
  expect(await screen.findByRole('menuitem', { name: /开发者工具/ })).toBeInTheDocument();
  await user.click(screen.getByRole('menuitem', { name: /设置/ }));
  expect(settings).toHaveBeenCalledOnce();
});

it('disables translation and save while a file is opening', async () => {
  await i18n.changeLanguage('zh-CN');
  renderWithProviders(
    <MenuBar
      onSaveDraftCopy={vi.fn()}
      onOpenFile={vi.fn()}
      onSaveFile={vi.fn()}
      onSaveAsFile={vi.fn()}
      onTranslateAll={vi.fn()}
      onSettings={vi.fn()}
      isTranslating={false}
      isLoadingFile
      hasEntries
      onTargetLanguageChange={vi.fn()}
    />
  );
  expect(screen.getByRole('button', { name: '批量翻译' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '保存' })).toBeDisabled();
  expect(screen.getByRole('button', { name: '导入文件' })).toBeEnabled();
});
