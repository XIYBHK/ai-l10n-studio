import { memo, useCallback, useEffect, useMemo, useState } from 'react';
import { Tooltip, Typography } from 'antd';
import {
  ArrowRightOutlined,
  BugOutlined,
  ApiOutlined,
  FileAddOutlined,
  MoonOutlined,
  SunOutlined,
  SaveOutlined,
  SettingOutlined,
  StopOutlined,
  TranslationOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useActiveAIConfig } from '../hooks/useConfig';
import { useSupportedLanguages } from '../hooks/useLanguage';
import { useTheme } from '../hooks/useTheme';
import {
  useEntries,
  useProgress,
  useSourceLanguage,
  useTargetLanguage,
  useTranslationStore,
} from '../store';
import type { LanguageInfo } from '../types/generated/LanguageInfo';
import { createModuleLogger } from '../utils/logger';
import { isEntryTranslated } from '../utils/poDocument';
import { ActionButton } from './ui';
import { LanguageSelector } from './LanguageSelector';
import styles from './MenuBar.module.css';
import studioMark from '../../assets/icon/studio.svg';
const { Text } = Typography;
const log = createModuleLogger('MenuBar');
interface MenuBarProps {
  onOpenFile: () => void;
  onSaveFile: () => void;
  onSaveAsFile: () => void;
  onTranslateAll: () => void;
  onSettings: () => void;
  onDevTools?: () => void;
  isTranslating: boolean;
  hasEntries: boolean;
  onCancelTranslation?: () => void;
  onTargetLanguageChange: (language: string) => Promise<void>;
}
function useWindowWidth() {
  const [width, setWidth] = useState(() =>
    typeof window === 'undefined' ? 1440 : window.innerWidth
  );
  useEffect(() => {
    const onResize = () => setWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return width;
}
function FileProgress({ isTranslating }: { isTranslating: boolean }) {
  const { t } = useTranslation();
  const entries = useEntries();
  const metadata = useTranslationStore((state) => state.document?.metadata);
  const progress = useProgress();
  const { total, translated } = useMemo(() => {
    const fields = metadata ?? {};
    let total = 0;
    let translated = 0;
    for (const entry of entries) {
      if (!entry.msgid || entry.obsolete) continue;
      total++;
      if (!entry.needsReview && isEntryTranslated(entry, fields)) translated++;
    }
    return { total, translated };
  }, [entries, metadata]);
  if (total === 0) return null;
  const percent = Math.round(isTranslating ? progress : (translated / total) * 100);
  const label = t(isTranslating ? 'aiWorkspace.translating' : 'entryList.translated');
  const value = isTranslating ? `${percent}%` : `${translated}/${total}`;

  return (
    <div
      className={`glass-surface ${styles.fileProgress}`}
      role="progressbar"
      aria-label={label}
      aria-valuenow={percent}
      aria-valuetext={value}
    >
      <svg viewBox="0 0 20 20" aria-hidden="true" className={styles.progressRing}>
        <circle className={styles.ringTrack} cx="10" cy="10" r="7" />
        <circle cx="10" cy="10" r="7" pathLength="100" strokeDasharray={`${percent} 100`} />
      </svg>
      <span className={styles.progressLabel}>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
export const MenuBar = memo(function MenuBar({
  onOpenFile,
  onSaveFile,
  onSaveAsFile,
  onTranslateAll,
  onSettings,
  onDevTools,
  isTranslating,
  hasEntries,
  onCancelTranslation,
  onTargetLanguageChange,
}: MenuBarProps) {
  const { t } = useTranslation();
  const { activeAIConfig } = useActiveAIConfig();
  const { isDark: isDarkMode, toggleTheme } = useTheme();
  const { languages } = useSupportedLanguages();
  const sourceLanguage = useSourceLanguage();
  const targetLanguage = useTargetLanguage();
  const isCompact = useWindowWidth() < 1100;
  const sourceName = languages.find((language) => language.code === sourceLanguage)?.display_name;
  const handleTargetLanguageChange = useCallback(
    (langCode: string, langInfo: LanguageInfo | undefined) => {
      void onTargetLanguageChange(langCode);
      if (langInfo) log.info('target language changed', { code: langInfo.code });
    },
    [onTargetLanguageChange]
  );
  const themeLabel = isDarkMode ? t('theme.light') : t('theme.dark');
  return (
    <nav className={styles.toolbar} aria-label={t('menu.mainMenu')}>
      <div className={`glass-surface ${styles.capsule} ${styles.context}`}>
        <div className={styles.brand}>
          <img className={styles.brandMark} src={studioMark} alt="" />
          <strong className={styles.brandName}>
            {isCompact ? t('app.nameShort') : t('app.name')}
          </strong>
        </div>
        {hasEntries && (
          <div className={styles.language}>
            <Text className={styles.source}>
              {sourceName || sourceLanguage || t('menu.autoDetect')}
            </Text>
            <ArrowRightOutlined className={styles.arrow} aria-hidden="true" />
            <LanguageSelector
              value={targetLanguage}
              onChange={handleTargetLanguageChange}
              placeholder={t('menu.targetLanguage')}
              disabled={isTranslating}
              style={{ width: isCompact ? 150 : 192 }}
            />
          </div>
        )}
      </div>
      <div className={styles.progressSlot}>
        {hasEntries && <FileProgress isTranslating={isTranslating} />}
      </div>
      <div className={`glass-surface ${styles.capsule}`}>
        {!activeAIConfig && (
          <Tooltip title={t('menu.configureAI')}>
            <ActionButton
              variant="text"
              size="small"
              icon={<ApiOutlined />}
              className={styles.warning}
              onClick={onSettings}
              aria-label={t('menu.configureAI')}
            />
          </Tooltip>
        )}
        <Tooltip title={t('menu.import')}>
          <ActionButton
            variant="secondary"
            className={styles.bezel}
            size="small"
            icon={<FileAddOutlined />}
            onClick={onOpenFile}
            aria-label={t('menu.import')}
          >
            {isCompact ? null : t('menu.import')}
          </ActionButton>
        </Tooltip>
        <Tooltip title={isTranslating ? t('menu.stopTranslation') : t('menu.batchTranslate')}>
          <ActionButton
            className={isTranslating ? styles.stop : styles.translate}
            variant={isTranslating ? 'danger' : 'primary'}
            size="small"
            icon={isTranslating ? <StopOutlined /> : <TranslationOutlined />}
            onClick={isTranslating ? onCancelTranslation : onTranslateAll}
            disabled={!activeAIConfig || !hasEntries}
            aria-busy={isTranslating}
            aria-label={isTranslating ? t('menu.stopTranslation') : t('menu.batchTranslate')}
          >
            {isCompact ? null : isTranslating ? t('menu.translating') : t('menu.batchTranslate')}
          </ActionButton>
        </Tooltip>
        <Tooltip title={t('menu.saveHint')}>
          <ActionButton
            variant="secondary"
            className={styles.bezel}
            size="small"
            icon={<SaveOutlined />}
            onClick={(event) => (event.shiftKey ? onSaveAsFile() : onSaveFile())}
            disabled={!hasEntries}
            data-testid="menu-save-button"
            aria-label={t('menu.save')}
          >
            {isCompact ? null : t('menu.save')}
          </ActionButton>
        </Tooltip>
        <div className={styles.actions}>
          <Tooltip title={themeLabel}>
            <ActionButton
              variant="text"
              size="small"
              icon={isDarkMode ? <SunOutlined /> : <MoonOutlined />}
              onClick={toggleTheme}
              data-testid="menu-theme-toggle"
              aria-label={themeLabel}
            />
          </Tooltip>
          <Tooltip title={t('menu.settings')}>
            <ActionButton
              variant="text"
              size="small"
              icon={<SettingOutlined />}
              onClick={onSettings}
              data-testid="menu-settings-button"
              aria-label={t('menu.settings')}
            />
          </Tooltip>
          {onDevTools && (
            <Tooltip title={t('menu.devTools')}>
              <ActionButton
                variant="text"
                size="small"
                icon={<BugOutlined />}
                onClick={onDevTools}
                data-testid="menu-devtools-button"
                aria-label={t('menu.devTools')}
              />
            </Tooltip>
          )}
        </div>
      </div>
    </nav>
  );
});
export default MenuBar;
