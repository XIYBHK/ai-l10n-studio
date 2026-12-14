import {
  lazy,
  memo,
  type PointerEvent,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useImperativeHandle,
  useMemo,
  useState,
} from 'react';
import { Badge, Dropdown, Tooltip, Typography } from 'antd';
import {
  ArrowRightOutlined,
  BugOutlined,
  ApiOutlined,
  AuditOutlined,
  CopyOutlined,
  EllipsisOutlined,
  CloudDownloadOutlined,
  FileAddOutlined,
  MoonOutlined,
  SearchOutlined,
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
import {
  CommandPalette,
  useCommandPaletteShortcut,
  WorkspaceCommandContext,
  type PaletteCommand,
  type WorkspaceLibrary,
} from './CommandPalette';
import { LazyModalFallback } from './ui/LazyModalFallback';
import styles from './MenuBar.module.css';
import { WindowTitleBar } from './WindowTitleBar';
const { Text } = Typography;
const log = createModuleLogger('MenuBar');
const WorkspaceLibraryDialog = lazy(() =>
  import('./AIWorkspace').then((module) => ({ default: module.WorkspaceLibraryDialog }))
);
const DeliveryCheckDialog = lazy(() => import('./DeliveryCheckDialog'));

// Only move the local highlight, never re-render the editor on pointer movement.
function reflectPointer({ currentTarget, clientX, pointerType }: PointerEvent<HTMLElement>) {
  if (pointerType !== 'mouse') return;
  const x = Math.round(clientX - currentTarget.getBoundingClientRect().left);
  currentTarget.style.setProperty('--reflection-x', `${x}px`);
}

interface MenuBarProps {
  onOpenFile: () => void;
  onSaveFile: () => void;
  onSaveAsFile: () => Promise<boolean> | void;
  onSaveDraftCopy: () => Promise<boolean> | void;
  onTranslateAll: () => void;
  onSettings: () => void;
  onUpdates?: () => void;
  updateAvailable?: boolean;
  onDevTools?: () => void;
  isTranslating: boolean;
  isLoadingFile?: boolean;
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
      className={styles.fileProgress}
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
  onSaveDraftCopy,
  onTranslateAll,
  onSettings,
  onUpdates,
  updateAvailable,
  onDevTools,
  isTranslating,
  isLoadingFile = false,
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
  const filePath = useTranslationStore((state) => state.currentFilePath);
  const documentRevision = useTranslationStore((state) => state.documentRevision);
  const workspaceCommands = useContext(WorkspaceCommandContext);
  const revealCurrentEntry = workspaceCommands?.revealCurrentEntry;
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [deliveryVisible, setDeliveryVisible] = useState<boolean | null>(null);
  const [library, setLibrary] = useState<{ library: WorkspaceLibrary; open: boolean } | null>(null);
  const openPalette = useCallback(() => setPaletteOpen(true), []);
  const closePalette = useCallback(() => setPaletteOpen(false), []);
  const openLibrary = useCallback((kind: WorkspaceLibrary) => {
    setLibrary({ library: kind, open: true });
  }, []);
  useCommandPaletteShortcut(openPalette);
  useImperativeHandle(workspaceCommands?.openLibrary, () => openLibrary, [openLibrary]);
  const selectPaletteEntry = useCallback(
    (index: number) => {
      const state = useTranslationStore.getState();
      if (state.documentRevision !== documentRevision) return;
      if (state.currentIndex === index) revealCurrentEntry?.current?.();
      else state.setCurrentIndex(index);
    },
    [documentRevision, revealCurrentEntry]
  );

  const isCompact = useWindowWidth() < 960;
  const sourceName = languages.find((language) => language.code === sourceLanguage)?.display_name;
  const handleTargetLanguageChange = useCallback(
    (langCode: string, langInfo: LanguageInfo | undefined) => {
      void onTargetLanguageChange(langCode);
      if (langInfo) log.info('target language changed', { code: langInfo.code });
    },
    [onTargetLanguageChange]
  );
  const themeLabel = isDarkMode ? t('theme.light') : t('theme.dark');
  const modifier = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘' : 'Ctrl+';
  const canCheckDelivery = hasEntries && !isLoadingFile && !isTranslating;
  const showDeliveryCheck = () => setDeliveryVisible(true);
  const batchLabel = t(
    isTranslating
      ? 'menu.stopTranslation'
      : activeAIConfig || !hasEntries
        ? 'menu.batchTranslate'
        : 'menu.setupAI'
  );
  const paletteCommands: PaletteCommand[] = [
    { id: 'open', label: t('menu.import'), shortcut: modifier + 'O', execute: onOpenFile },
    { id: 'theme', label: themeLabel, execute: toggleTheme },
    { id: 'settings', label: t('menu.settings'), execute: onSettings },
    { id: 'memory', label: t('commandPalette.openMemory'), execute: () => openLibrary('memory') },
    { id: 'terms', label: t('commandPalette.openTerms'), execute: () => openLibrary('terms') },
  ];
  if (hasEntries && !isLoadingFile) {
    paletteCommands.splice(1, 0, {
      id: 'save',
      label: t('menu.save'),
      shortcut: modifier + 'S',
      execute: onSaveFile,
    });
  }
  if (canCheckDelivery) {
    paletteCommands.push(
      { id: 'delivery-check', label: t('deliveryCheck.title'), execute: showDeliveryCheck },
      {
        id: 'save-as',
        label: t('menu.saveAs'),
        shortcut: modifier + 'Shift+S',
        execute: onSaveAsFile,
      }
    );
  }
  if (isTranslating && onCancelTranslation) {
    paletteCommands.unshift({
      id: 'stop',
      label: t('menu.stopTranslation'),
      execute: onCancelTranslation,
    });
  } else if (!isTranslating && !isLoadingFile && hasEntries) {
    paletteCommands.unshift({
      id: 'translate',
      label: batchLabel,
      execute: onTranslateAll,
    });
  }
  if (workspaceCommands && (hasEntries || filePath)) {
    paletteCommands.push({
      id: 'assistant',
      label: t('commandPalette.assistant'),
      execute: () => workspaceCommands.toggleAssistant.current?.(),
    });
  }

  return (
    <>
      <WindowTitleBar filePath={filePath}>
        <button
          type="button"
          className={`glass-surface ${styles.commandTrigger}`}
          onPointerMove={reflectPointer}
          aria-label={t('commandPalette.title')}
          aria-haspopup="dialog"
          aria-keyshortcuts="Meta+K Control+K"
          onClick={openPalette}
        >
          <SearchOutlined aria-hidden="true" />
          <span>{t('commandPalette.search')}</span>
          <kbd>{modifier}K</kbd>
        </button>
      </WindowTitleBar>
      <nav className={styles.toolbar} aria-label={t('menu.mainMenu')}>
        {hasEntries && (
          <div
            className={`glass-surface ${styles.capsule} ${styles.context}`}
            onPointerMove={reflectPointer}
          >
            <div className={styles.language}>
              <Text className={styles.source}>
                {sourceName || sourceLanguage || t('menu.autoDetect')}
              </Text>
              <ArrowRightOutlined className={styles.arrow} aria-hidden="true" />
              <LanguageSelector
                shortLabel
                value={targetLanguage}
                onChange={handleTargetLanguageChange}
                placeholder={t('menu.targetLanguage')}
                disabled={isTranslating || isLoadingFile}
                style={{ width: isCompact ? 150 : 192 }}
              />
            </div>
            <FileProgress isTranslating={isTranslating} />
          </div>
        )}
        <div className={`glass-surface ${styles.capsule}`} onPointerMove={reflectPointer}>
          {!activeAIConfig && !hasEntries && (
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
          <Tooltip title={batchLabel}>
            <ActionButton
              className={isTranslating ? styles.stop : undefined}
              variant={isTranslating ? 'danger' : 'primary'}
              size="small"
              icon={
                isTranslating ? (
                  <StopOutlined />
                ) : activeAIConfig || !hasEntries ? (
                  <TranslationOutlined />
                ) : (
                  <ApiOutlined />
                )
              }
              onClick={isTranslating ? onCancelTranslation : onTranslateAll}
              disabled={!hasEntries || (isLoadingFile && !isTranslating)}
              aria-busy={isTranslating}
              aria-label={batchLabel}
            >
              {isCompact ? null : isTranslating ? t('menu.translating') : batchLabel}
            </ActionButton>
          </Tooltip>
          <Tooltip title={t('menu.saveHint')}>
            <ActionButton
              variant="secondary"
              className={styles.bezel}
              size="small"
              icon={<SaveOutlined />}
              onClick={(event) => (event.shiftKey ? onSaveAsFile() : onSaveFile())}
              disabled={!hasEntries || isLoadingFile}
              data-testid="menu-save-button"
              aria-label={t('menu.save')}
            >
              {isCompact ? null : t('menu.save')}
            </ActionButton>
          </Tooltip>
          {hasEntries && (
            <Tooltip title={t('deliveryCheck.title')}>
              <ActionButton
                variant="secondary"
                className={styles.bezel}
                size="small"
                icon={<AuditOutlined />}
                onClick={showDeliveryCheck}
                disabled={!canCheckDelivery}
                data-testid="menu-delivery-check"
                aria-label={t('deliveryCheck.title')}
              >
                {isCompact ? null : t('deliveryCheck.title')}
              </ActionButton>
            </Tooltip>
          )}
          <div className={styles.actions}>
            <Dropdown
              trigger={['click']}
              placement="bottomRight"
              autoFocus
              menu={{
                items: [
                  ...(canCheckDelivery
                    ? [
                        {
                          key: 'save-as',
                          icon: <CopyOutlined />,
                          label: <span data-testid="menu-save-as">{t('menu.saveAs')}</span>,
                          onClick: onSaveAsFile,
                        },
                      ]
                    : []),
                  {
                    key: 'settings',
                    icon: <SettingOutlined />,
                    label: <span data-testid="menu-settings-button">{t('menu.settings')}</span>,
                    onClick: onSettings,
                  },
                  ...(onUpdates
                    ? [
                        {
                          key: 'updates',
                          icon: <CloudDownloadOutlined />,
                          label: (
                            <span data-testid="menu-updates">
                              {t(updateAvailable ? 'updates.available' : 'updates.title')}
                            </span>
                          ),
                          onClick: onUpdates,
                        },
                      ]
                    : []),
                  {
                    key: 'theme',
                    icon: isDarkMode ? <SunOutlined /> : <MoonOutlined />,
                    label: <span data-testid="menu-theme-toggle">{themeLabel}</span>,
                    onClick: toggleTheme,
                  },
                  ...(onDevTools
                    ? [
                        {
                          key: 'devtools',
                          icon: <BugOutlined />,
                          label: (
                            <span data-testid="menu-devtools-button">{t('menu.devTools')}</span>
                          ),
                          onClick: onDevTools,
                        },
                      ]
                    : []),
                ],
              }}
            >
              <button
                className={styles.more}
                type="button"
                aria-label={t('menu.more')}
                aria-haspopup="menu"
                data-testid="menu-more"
              >
                {updateAvailable ? (
                  <Badge dot>
                    <EllipsisOutlined />
                  </Badge>
                ) : (
                  <EllipsisOutlined />
                )}
              </button>
            </Dropdown>
          </div>
        </div>
      </nav>
      <CommandPalette
        open={paletteOpen}
        onClose={closePalette}
        commands={paletteCommands}
        onEntrySelect={selectPaletteEntry}
      />
      {deliveryVisible !== null && (
        <Suspense fallback={<LazyModalFallback onClose={() => setDeliveryVisible(null)} />}>
          <DeliveryCheckDialog
            open={deliveryVisible}
            onClose={() => setDeliveryVisible(false)}
            afterClose={() => setDeliveryVisible((visible) => (visible === false ? null : visible))}
            onSelectEntry={selectPaletteEntry}
            onSaveAs={(draft) => (draft ? onSaveDraftCopy() : onSaveAsFile())}
          />
        </Suspense>
      )}
      {library && (
        <Suspense fallback={<LazyModalFallback onClose={() => setLibrary(null)} />}>
          <WorkspaceLibraryDialog
            library={library.library}
            visible={library.open}
            onClose={() => setLibrary({ ...library, open: false })}
            afterClose={() => setLibrary((value) => (value?.open === false ? null : value))}
            onLoadCancel={() => setLibrary(null)}
          />
        </Suspense>
      )}
    </>
  );
});
export default MenuBar;
