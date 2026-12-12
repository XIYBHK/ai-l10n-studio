import { screen } from '@testing-library/react';
import { LanguageSelector } from '../../components/LanguageSelector';
import { renderWithProviders } from '../../test/renderWithProviders';

vi.mock('../../hooks/useLanguage', () => ({
  useSupportedLanguages: () => ({
    languages: [
      { code: 'zh-CN', display_name: '简体中文', english_name: 'Simplified Chinese' },
      { code: 'fr-FR', display_name: 'Français', english_name: 'French' },
    ],
    isLoading: false,
  }),
}));

describe('LanguageSelector', () => {
  it('resolves underscore aliases to the supported language label', () => {
    renderWithProviders(<LanguageSelector value="zh_CN" />);

    expect(screen.getByText('简体中文 (Simplified Chinese)')).toBeInTheDocument();
  });

  it('keeps an unknown language code visible', () => {
    renderWithProviders(<LanguageSelector value="xx_YY" />);

    expect(screen.getByText('xx_YY')).toBeInTheDocument();
  });

  it('shows only the local language name in the toolbar', () => {
    renderWithProviders(<LanguageSelector value="zh_CN" shortLabel />);
    expect(screen.getByText('简体中文')).toBeInTheDocument();
  });
});
