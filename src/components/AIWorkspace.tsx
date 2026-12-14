import { lazy, memo, Suspense, useContext, useEffect, useState, type KeyboardEvent } from 'react';
import { Drawer, Tag } from 'antd';
import {
  ArrowRightOutlined,
  BookOutlined,
  DatabaseOutlined,
  ThunderboltOutlined,
} from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { useCumulativeStats, useResetCumulativeStatsAction, useSessionStats } from '../store';
import { useAppStore } from '../store/useAppStore';
import { useActiveAIConfig } from '../hooks/useConfig';
import { aiModelCommands } from '../services/aiCommands';
import type { ModelInfo } from '../types/generated/ModelInfo';
import type { TranslationStats } from '../types/tauri';
import { createModuleLogger } from '../utils/logger';
import { CumulativeStatsSection, SessionStatsSection } from './aiWorkspaceSections';
import styles from './AIWorkspace.module.css';
import { LazyModalFallback } from './ui/LazyModalFallback';
import { WorkspaceCommandContext, type WorkspaceLibrary } from './CommandPalette';
import { MemoryAdmissionPanel } from './MemoryAdmissionPanel';
import type { MemoryAdmissionPanelProps } from './MemoryAdmissionPanel';

const log = createModuleLogger('AIWorkspace');
const MemoryManager = lazy(() =>
  import('./MemoryManager').then((module) => ({ default: module.MemoryManager }))
);
const TermLibraryManager = lazy(() =>
  import('./TermLibraryManager').then((module) => ({ default: module.TermLibraryManager }))
);

export function WorkspaceLibraryDialog({
  library,
  visible,
  onClose,
  afterClose,
  onLoadCancel,
}: {
  library: WorkspaceLibrary;
  visible: boolean;
  onClose: () => void;
  afterClose: () => void;
  onLoadCancel: () => void;
}) {
  const Manager = library === 'memory' ? MemoryManager : TermLibraryManager;
  return (
    <Suspense fallback={<LazyModalFallback onClose={onLoadCancel} />}>
      <Manager visible={visible} onClose={onClose} afterClose={afterClose} />
    </Suspense>
  );
}
interface AIWorkspaceProps {
  isTranslating: boolean;
  onResetStats?: () => void;
  compact?: boolean;
  open?: boolean;
  onClose?: () => void;
  memoryCandidates?: MemoryAdmissionPanelProps['candidates'];
  onConfirmMemoryCandidates?: MemoryAdmissionPanelProps['onConfirm'];
  onDismissMemoryCandidates?: MemoryAdmissionPanelProps['onCancel'];
}

export const AIWorkspace = memo(function AIWorkspace({
  isTranslating,
  onResetStats,
  compact = false,
  open = false,
  onClose,
  memoryCandidates = [],
  onConfirmMemoryCandidates,
  onDismissMemoryCandidates,
}: AIWorkspaceProps) {
  const { t } = useTranslation();
  // null is unmounted; false lets Modal finish closing and restore trigger focus.
  const commands = useContext(WorkspaceCommandContext);
  const [localLibrary, setLocalLibrary] = useState<{
    library: WorkspaceLibrary;
    open: boolean;
  } | null>(null);
  const openLibrary = (library: WorkspaceLibrary) => {
    const open = commands?.openLibrary.current;
    if (open) open(library);
    else setLocalLibrary({ library, open: true });
  };
  const cumulativeStats = useCumulativeStats();
  const resetCumulativeStats = useResetCumulativeStatsAction();
  const sessionStats = useSessionStats();
  const language = useAppStore((state) => state.language);
  const { activeAIConfig } = useActiveAIConfig();
  const [modelInfo, setModelInfo] = useState<ModelInfo | null>(null);
  useEffect(() => {
    let active = true;
    if (activeAIConfig?.catalogProviderId && activeAIConfig.model) {
      aiModelCommands
        .getModelInfo(activeAIConfig.catalogProviderId, activeAIConfig.model)
        .then((info) => {
          if (!active) return;
          setModelInfo(info);
          if (info?.supports_cache) log.debug('model supports cache', { model: info.name });
        })
        .catch((err) => {
          if (active) {
            log.error('failed to load model info:', err);
            setModelInfo(null);
          }
        });
    } else setModelInfo(null);
    return () => {
      active = false;
    };
  }, [activeAIConfig?.catalogProviderId, activeAIConfig?.model]);
  const hasData = (stats: TranslationStats) =>
    stats.total > 0 ||
    stats.tm_hits + stats.deduplicated + stats.ai_translated + stats.tm_learned > 0 ||
    stats.token_stats.input_tokens + stats.token_stats.output_tokens > 0 ||
    stats.token_stats.cost > 0 ||
    stats.token_stats.unpriced_requests > 0;
  const hasSessionData = hasData(sessionStats);
  const hasCumulativeData = hasData(cumulativeStats);
  const hasStats = hasSessionData || hasCumulativeData;
  const handleReset = () => {
    resetCumulativeStats();
    onResetStats?.();
  };
  const handleEscape = (event: KeyboardEvent) => {
    if (
      event.key === 'Escape' &&
      !event.defaultPrevented &&
      !event.nativeEvent.isComposing &&
      event.target instanceof Node &&
      event.currentTarget.contains(event.target)
    ) {
      event.stopPropagation();
      onClose?.();
    }
  };
  const heading = (
    <div className={styles.heading}>
      <span className={styles.icon}>
        <ThunderboltOutlined aria-hidden="true" />
      </span>
      <div>
        <div className={styles.title}>
          {t('aiWorkspace.title')}
          {isTranslating && <Tag color="processing">{t('aiWorkspace.translating')}</Tag>}
        </div>
        <div className={styles.description}>{t('aiWorkspace.description')}</div>
      </div>
    </div>
  );
  const content = (
    <div className={styles.workspace} role="complementary" aria-label={t('aiWorkspace.title')}>
      {!compact && <header className={styles.header}>{heading}</header>}
      <div className={styles.status}>
        <span className={styles.statusDot} data-active={!!activeAIConfig} aria-hidden="true" />
        {activeAIConfig ? (
          <>
            <span>{activeAIConfig.displayName}</span>
            <span className={styles.model} title={modelInfo?.name ?? activeAIConfig.model}>
              {activeAIConfig.model}
            </span>
          </>
        ) : (
          <span>{t('aiWorkspace.configureService')}</span>
        )}
      </div>
      <div className={styles.content}>
        {memoryCandidates.length > 0 && onConfirmMemoryCandidates && onDismissMemoryCandidates && (
          <MemoryAdmissionPanel
            candidates={memoryCandidates}
            onConfirm={onConfirmMemoryCandidates}
            onCancel={onDismissMemoryCandidates}
          />
        )}
        {hasStats ? (
          <>
            {hasSessionData && (
              <SessionStatsSection sessionStats={sessionStats} language={language} />
            )}
            {hasCumulativeData && (
              <CumulativeStatsSection
                cumulativeStats={cumulativeStats}
                language={language}
                onReset={handleReset}
              />
            )}
          </>
        ) : (
          <div className={styles.empty}>
            <ThunderboltOutlined className={styles.emptyIcon} aria-hidden="true" />
            <div className={styles.emptyTitle}>{t('aiWorkspace.readyTitle')}</div>
            <p className={styles.emptyDescription}>{t('aiWorkspace.readyDescription')}</p>
          </div>
        )}
        <section className={styles.resourcesSection}>
          <h3 className={styles.resourcesTitle}>{t('aiWorkspace.resources')}</h3>
          <div className={styles.resources}>
            <button
              type="button"
              className={styles.resource}
              onClick={() => openLibrary('memory')}
              data-testid="open-memory-manager"
            >
              <DatabaseOutlined aria-hidden="true" />
              <span className={styles.resourceText}>
                <strong>{t('aiWorkspace.memory')}</strong>
                <small>{t('aiWorkspace.memoryDescription')}</small>
              </span>
              <ArrowRightOutlined className={styles.resourceArrow} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={styles.resource}
              onClick={() => openLibrary('terms')}
              data-testid="open-term-manager"
            >
              <BookOutlined aria-hidden="true" />
              <span className={styles.resourceText}>
                <strong>{t('aiWorkspace.terms')}</strong>
                <small>{t('aiWorkspace.termsDescription')}</small>
              </span>
              <ArrowRightOutlined className={styles.resourceArrow} aria-hidden="true" />
            </button>
          </div>
        </section>
      </div>
    </div>
  );
  return (
    <>
      {compact ? (
        <Drawer
          title={heading}
          getContainer={false}
          open={open}
          onClose={onClose}
          mask={false}
          aria-modal={false}
          autoFocus={false}
          focusable={{ trap: false, focusTriggerAfterClose: false }}
          keyboard={false}
          onKeyDown={handleEscape}
          size="min(320px, calc(100vw - 20px))"
          classNames={{ wrapper: styles.drawerWrapper, section: styles.drawerGlass }}
          styles={{ body: { padding: 0 } }}
        >
          <div id="workspace-assistant" className={styles.drawerContent}>
            {content}
          </div>
        </Drawer>
      ) : (
        <div
          id="workspace-assistant"
          className={`glass-surface ${styles.inlineContent}`}
          onKeyDown={handleEscape}
        >
          {content}
        </div>
      )}
      {localLibrary && (
        <WorkspaceLibraryDialog
          library={localLibrary.library}
          visible={localLibrary.open}
          onClose={() => setLocalLibrary({ ...localLibrary, open: false })}
          afterClose={() => setLocalLibrary((value) => (value?.open === false ? null : value))}
          onLoadCancel={() => setLocalLibrary(null)}
        />
      )}
    </>
  );
});
