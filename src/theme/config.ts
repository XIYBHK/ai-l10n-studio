import type { ThemeConfig } from 'antd';
import { theme } from 'antd';
import tokenCss from '../index.css?inline';

// Ant Design's palette algorithm needs resolved values, not CSS var() references.
// Read the bundled token stylesheet so both systems share one source of truth.
function createTheme(mode: 'light' | 'dark'): ThemeConfig {
  const root = tokenCss.match(/:root\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  const dark = tokenCss.match(/\[data-theme=['"]?dark['"]?\]\s*\{([\s\S]*?)\}/)?.[1] ?? '';
  const values = new Map(
    Array.from(
      `${root};\n${mode === 'dark' ? dark : ''}`.matchAll(/--([\w-]+):\s*([^;]+)(?:;|$)/g),
      ([, name, value]) => [name, value.trim()] as const
    )
  );
  const token = (name: string): string => {
    const value = values.get(name);
    if (!value) throw new Error(`Missing design token: --${name}`);
    return value;
  };
  const color = (name: string) => token(`color-${name}`);
  const controlRadius = Number.parseFloat(token('radius-base'));
  return {
    algorithm:
      mode === 'dark'
        ? (seed) => ({
            ...theme.darkAlgorithm(seed),
            // Preserve the system accent after Ant Design generates its dark palette.
            colorPrimary: seed.colorPrimary,
          })
        : theme.defaultAlgorithm,
    token: {
      colorPrimary: color('brandPrimary'),
      colorPrimaryHover: color('brandHover'),
      colorPrimaryActive: color('brandActive'),
      colorSuccess: color('statusTranslated'),
      colorWarning: color('warning'),
      colorError: color('error'),
      colorInfo: color('brandSecondary'),
      colorLink: color('accentText'),
      colorLinkHover: color('accentText'),
      colorBgBase: color('bgSecondary'),
      colorBgContainer: color('bgPrimary'),
      colorBgElevated: color('bgElevated'),
      colorBgLayout: color('bgSecondary'),
      colorText: color('textPrimary'),
      colorTextSecondary: color('textSecondary'),
      colorTextTertiary: color('textTertiary'),
      colorTextDisabled: color('textMuted'),
      colorTextPlaceholder: color('textTertiary'),
      colorBorder: color('borderPrimary'),
      colorBorderSecondary: color('borderSecondary'),
      colorSplit: color('borderSecondary'),
      colorBgMask: color('overlayBg'),
      borderRadius: controlRadius,
      borderRadiusSM: controlRadius,
      fontFamily: token('body-font'),
      fontSize: Number.parseFloat(token('font-size-base')),
      controlHeight: Number.parseFloat(token('control-height-base')),
      controlHeightSM: Number.parseFloat(token('control-height-sm')),
      controlHeightLG: Number.parseFloat(token('control-height-lg')),
      boxShadow: token('shadow-md'),
      boxShadowSecondary: token('shadow-lg'),
      boxShadowTertiary: token('shadow-sm'),
      motionDurationFast: token('duration-fast'),
      motionDurationMid: token('duration-base'),
      motionDurationSlow: token('duration-slow'),
      motionEaseOut: token('ease-out'),
      motionEaseInOut: token('ease-in-out'),
    },
    components: {
      Button: {
        primaryColor: color('onBrand'),
        colorPrimary: color('primaryButton'),
        colorPrimaryHover: color('brandHover'),
        colorPrimaryActive: color('brandActive'),
        primaryShadow: token('shadow-bezel'),
        defaultShadow: 'none',
        defaultBg: color('bgPrimary'),
        defaultColor: color('textPrimary'),
        defaultBorderColor: color('borderPrimary'),
        defaultHoverBg: color('hoverBg'),
        defaultHoverColor: color('accentText'),
        defaultActiveBg: color('activeBg'),
        defaultActiveColor: color('accentText'),
      },
      Input: {
        activeShadow: token('shadow-focus'),
        hoverBorderColor: color('brandPrimary'),
      },
      Segmented: {
        trackBg: color('bgTertiary'),
        itemSelectedBg: color('bgPrimary'),
        itemSelectedColor: color('textPrimary'),
      },
      Tabs: { titleFontSize: Number.parseFloat(token('font-size-sm')) },
      Select: {
        colorBgElevated: token('glass-popup'),
        optionActiveBg: color('hoverBg'),
        optionSelectedBg: color('selectedBg'),
        optionSelectedColor: color('textPrimary'),
      },
      Dropdown: { colorBgElevated: token('glass-popup') },
      Popover: { colorBgElevated: token('glass-popup') },
      Message: { contentBg: token('glass-popup') },
      Progress: { defaultColor: color('brandPrimary'), remainingColor: token('segmented-track') },
      Table: {
        headerBg: color('bgSecondary'),
        headerColor: color('textSecondary'),
        rowHoverBg: color('hoverBg'),
      },
      Modal: { contentBg: color('bgElevated'), headerBg: color('bgElevated') },
      Drawer: { colorBgElevated: color('bgElevated') },
      Layout: { headerBg: color('bgSecondary'), bodyBg: color('bgSecondary') },
    },
  };
}

export const lightTheme = createTheme('light');
export const darkTheme = createTheme('dark');
