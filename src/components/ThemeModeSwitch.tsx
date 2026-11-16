import { memo } from 'react';
import { Segmented } from 'antd';
import { BulbOutlined, MoonOutlined, DesktopOutlined } from '@ant-design/icons';
import { useTheme } from '../hooks/useTheme';
import { useTranslation } from 'react-i18next';

interface ThemeModeSwitchProps {
  style?: React.CSSProperties;
  className?: string;
}

export const ThemeModeSwitch = memo(function ThemeModeSwitch({
  style,
  className,
}: ThemeModeSwitchProps) {
  const { themeMode, setTheme } = useTheme();
  const { t } = useTranslation();

  const options = [
    {
      label: (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
            fontSize: 'var(--font-size-base)',
          }}
        >
          <BulbOutlined />
          <span>{t('theme.light')}</span>
        </div>
      ),
      value: 'light',
    },
    {
      label: (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
            fontSize: 'var(--font-size-base)',
          }}
        >
          <MoonOutlined />
          <span>{t('theme.dark')}</span>
        </div>
      ),
      value: 'dark',
    },
    {
      label: (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            gap: 'var(--space-1)',
            fontSize: 'var(--font-size-base)',
          }}
        >
          <DesktopOutlined />
          <span>{t('theme.system')}</span>
        </div>
      ),
      value: 'system',
    },
  ];

  return (
    <Segmented
      data-testid="theme-mode-switch"
      style={style}
      className={className}
      options={options}
      value={themeMode}
      onChange={(value) => setTheme(value as 'light' | 'dark' | 'system')}
    />
  );
});
