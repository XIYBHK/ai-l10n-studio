import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { SWRConfig } from 'swr';
import AppShell from '../../AppShell';
import i18n from '../../i18n/config';
import { useAppStore } from '../../store/useAppStore';
import { render } from '@testing-library/react';

const getConfiguration = vi.hoisted(() => vi.fn());
const flow = vi.hoisted(() => ({
  open: vi.fn(),
  save: vi.fn(),
  saveAs: vi.fn(),
  translate: vi.fn(),
}));
vi.mock('../../services/aiCommands', () => ({
  modelConfigurationCommands: { get: getConfiguration },
}));
vi.mock('../../hooks/useTheme', () => ({
  useThemeRuntime: () => ({ themeConfig: {}, appliedTheme: 'light', isDark: false }),
}));
vi.mock('../../hooks/useTranslationFlow', () => ({
  useTranslationFlow: () => ({
    entries: [],
    isTranslating: false,
    progress: 0,
    openFile: flow.open,
    saveFile: flow.save,
    saveAsFile: flow.saveAs,
    translateAll: flow.translate,
  }),
}));
vi.mock('../../components/MenuBar', () => ({
  MenuBar: ({
    onOpenFile,
    onSaveFile,
    onTranslateAll,
  }: {
    onOpenFile: () => void;
    onSaveFile: () => void;
    onTranslateAll: () => void;
  }) => (
    <>
      <button onClick={onOpenFile}>Open file</button>
      <button onClick={onSaveFile}>Save draft</button>
      <button onClick={onTranslateAll}>Translate</button>
    </>
  ),
}));
vi.mock('../../components/TranslationWorkspace', () => ({
  TranslationWorkspace: () => <div>Workspace</div>,
}));
vi.mock('../../components/SettingsModal', () => ({
  SettingsModal: () => <div role="dialog">Settings</div>,
}));

describe('model configuration startup', () => {
  beforeEach(async () => {
    getConfiguration.mockReset();
    flow.open.mockReset();
    flow.save.mockReset();
    flow.saveAs.mockReset();
    flow.translate.mockReset();
    useAppStore.setState({ language: 'en-US' });
    await i18n.changeLanguage('en-US');
  });

  function mount() {
    render(
      <SWRConfig value={{ provider: () => new Map(), shouldRetryOnError: false }}>
        <AppShell />
      </SWRConfig>
    );
  }

  it('shows a retryable read failure without opening unconfigured-model settings', async () => {
    getConfiguration.mockRejectedValueOnce(new Error('read failed')).mockResolvedValue({
      providers: [],
      defaultModel: { providerId: 'local', modelId: 'model' },
    });
    mount();
    expect(await screen.findByText('Unable to load model settings')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await userEvent.setup().click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() =>
      expect(screen.queryByText('Unable to load model settings')).not.toBeInTheDocument()
    );
    expect(getConfiguration).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('allows opening and saving without a key and asks to configure AI only on request', async () => {
    getConfiguration.mockResolvedValue({ providers: [], defaultModel: null });
    mount();
    const user = userEvent.setup();
    await waitFor(() => expect(getConfiguration).toHaveBeenCalledOnce());
    await user.click(await screen.findByRole('button', { name: 'Open file' }));
    await user.click(screen.getByRole('button', { name: 'Save draft' }));
    expect(flow.open).toHaveBeenCalledOnce();
    expect(flow.save).toHaveBeenCalledOnce();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Translate' }));
    expect(await screen.findByText('Settings')).toBeInTheDocument();
    expect(flow.translate).not.toHaveBeenCalled();
  });
  it('routes Ctrl+Shift+S to Save As and Ctrl+S to Save', async () => {
    getConfiguration.mockResolvedValue({
      providers: [],
      defaultModel: { providerId: 'local', modelId: 'model' },
    });
    mount();
    await screen.findByText('Workspace');
    const user = userEvent.setup();
    await user.keyboard('{Control>}{Shift>}S{/Shift}{/Control}');
    expect(flow.saveAs).toHaveBeenCalledOnce();
    expect(flow.save).not.toHaveBeenCalled();
    await user.keyboard('{Control>}s{/Control}');
    expect(flow.save).toHaveBeenCalledOnce();
  });
  it('blocks desktop refresh shortcuts even while a dialog is open', async () => {
    getConfiguration.mockResolvedValue({ providers: [], defaultModel: null });
    mount();
    await userEvent.setup().click(await screen.findByRole('button', { name: 'Translate' }));
    await screen.findByRole('dialog');
    const keys = [
      { key: 'F5' },
      { key: 'F5', ctrlKey: true },
      { key: 'r', ctrlKey: true },
      { key: 'R', ctrlKey: true, shiftKey: true },
      { key: 'r', metaKey: true },
    ];
    for (const key of keys) {
      const event = new KeyboardEvent('keydown', { ...key, bubbles: true, cancelable: true });
      window.dispatchEvent(event);
      expect(event.defaultPrevented).toBe(true);
    }
    expect(flow.save).not.toHaveBeenCalled();
  });
});
