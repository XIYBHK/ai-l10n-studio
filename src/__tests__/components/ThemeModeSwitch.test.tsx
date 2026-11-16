import userEvent from '@testing-library/user-event';
import { screen, waitFor } from '@testing-library/react';
import { ThemeModeSwitch } from '../../components/ThemeModeSwitch';
import { useAppStore } from '../../store/useAppStore';
import { renderWithProviders } from '../../test/renderWithProviders';
import { useThemeRuntime } from '../../hooks/useTheme';
import i18n from '../../i18n/config';

function ThemePage() {
  useThemeRuntime();
  return <ThemeModeSwitch />;
}

describe('ThemeModeSwitch', () => {
  beforeEach(() => {
    useAppStore.setState({
      theme: 'system',
      language: 'zh-CN',
      systemTheme: 'light',
    });
  });

  afterEach(async () => {
    await i18n.changeLanguage('zh-CN');
  });

  it('updates labels when the application language changes', async () => {
    renderWithProviders(<ThemePage />);

    await i18n.changeLanguage('en-US');

    await waitFor(() => {
      expect(screen.getByText('Light')).toBeInTheDocument();
      expect(screen.getByText('Dark')).toBeInTheDocument();
      expect(screen.getByText('System')).toBeInTheDocument();
    });
  });

  it('updates the applied theme when the user selects dark mode', async () => {
    const user = userEvent.setup();

    renderWithProviders(<ThemePage />);

    const options = screen.getByTestId('theme-mode-switch').querySelectorAll('label');
    await user.click(options[1] as HTMLElement);

    await waitFor(() => {
      expect(useAppStore.getState().theme).toBe('dark');
      expect(document.documentElement).toHaveAttribute('data-theme', 'dark');
      expect(document.body).toHaveAttribute('data-theme', 'dark');
    });
  });

  it('keeps system mode aligned with the mocked system theme', async () => {
    const user = userEvent.setup();

    renderWithProviders(<ThemePage />);

    const options = screen.getByTestId('theme-mode-switch').querySelectorAll('label');
    await user.click(options[2] as HTMLElement);

    await waitFor(() => {
      expect(useAppStore.getState().theme).toBe('system');
      expect(document.documentElement).toHaveAttribute('data-theme', 'light');
    });
  });
});
