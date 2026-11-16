import { memo } from 'react';
import { BarChartOutlined, InfoCircleOutlined } from '@ant-design/icons';
import { Tooltip } from 'antd';
import { useTranslation } from 'react-i18next';
import { formatTokens } from '../../utils/formatters';
import type { SessionStatsSectionProps } from './types';
import { StatCard } from './StatCard';
import { TokenCard } from './TokenCard';
import { CostBreakdown } from './CostBreakdown';
import { EfficiencyTip } from './EfficiencyTip';
import styles from './Stats.module.css';

export const SESSION_CARD_DATA = [
  { key: 'ai_translated', label: 'aiTranslated', color: 'textPrimary' },
  { key: 'tm_hits', label: 'memoryHits', color: 'statusTranslated' },
  { key: 'deduplicated', label: 'deduplication', color: 'textPrimary' },
  { key: 'tm_learned', label: 'tmLearned', color: 'brandPrimary' },
] as const;

export const SessionStatsSection = memo(function SessionStatsSection({
  sessionStats,
  language,
}: SessionStatsSectionProps) {
  const { t } = useTranslation();
  const tokens = sessionStats.token_stats;
  return (
    <section aria-label={t('aiWorkspace.session')} className={styles.section}>
      <div className={styles.heading}>
        <BarChartOutlined aria-hidden="true" />
        <h2>{t('aiWorkspace.session')}</h2>
        <Tooltip title={t('aiWorkspace.processingScope')}>
          <button
            type="button"
            className={styles.info}
            aria-label={t('aiWorkspace.processingScope')}
          >
            <InfoCircleOutlined aria-hidden="true" />
          </button>
        </Tooltip>
      </div>
      <p className={styles.scope}>{t('aiWorkspace.sessionScope')}</p>
      <div className={styles.metrics}>
        {SESSION_CARD_DATA.map((item) => (
          <StatCard
            key={item.key}
            title={t(`aiWorkspace.${item.label}`)}
            value={formatTokens(sessionStats[item.key], language)}
            suffix={t('aiWorkspace.entriesUnit', { count: sessionStats[item.key] })}
            color={item.color}
          />
        ))}
      </div>
      <div className={styles.usage}>
        <h3>{t('aiWorkspace.tokenUsage')}</h3>
        <div className={styles.tokens}>
          <TokenCard
            label={t('aiWorkspace.input')}
            value={formatTokens(tokens.input_tokens, language)}
          />
          <TokenCard
            label={t('aiWorkspace.output')}
            value={formatTokens(tokens.output_tokens, language)}
          />
          <TokenCard
            label={t('aiWorkspace.total')}
            value={formatTokens(tokens.total_tokens, language)}
          />
        </div>
      </div>
      <CostBreakdown
        cost={tokens.cost}
        language={language}
        unpricedRequests={tokens.unpriced_requests}
      />
      <EfficiencyTip saved={sessionStats.tm_hits + sessionStats.deduplicated} />
    </section>
  );
});
