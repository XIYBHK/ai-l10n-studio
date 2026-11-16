import { memo } from 'react';
import { Button, Collapse, Popconfirm } from 'antd';
import { ReloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { formatTokens } from '../../utils/formatters';
import { CostBreakdown } from './CostBreakdown';
import type { CumulativeStatsSectionProps } from './types';
import { StatCard } from './StatCard';
import { SESSION_CARD_DATA } from './SessionStatsSection';
import styles from './Stats.module.css';

export const CumulativeStatsSection = memo(function CumulativeStatsSection({
  cumulativeStats,
  language,
  onReset,
}: CumulativeStatsSectionProps) {
  const { t } = useTranslation();
  return (
    <Collapse
      ghost
      className={styles.history}
      items={[
        {
          key: 'history',
          label: t('aiWorkspace.cumulative'),
          extra: (
            <span className={styles.historySummary}>
              {formatTokens(
                cumulativeStats.ai_translated +
                  cumulativeStats.tm_hits +
                  cumulativeStats.deduplicated,
                language
              )}{' '}
              {t('aiWorkspace.entriesUnit', {
                count:
                  cumulativeStats.ai_translated +
                  cumulativeStats.tm_hits +
                  cumulativeStats.deduplicated,
              })}
            </span>
          ),
          children: (
            <>
              <p className={styles.scope}>{t('aiWorkspace.cumulativeScope')}</p>
              <div className={styles.historyActions}>
                <Popconfirm
                  title={t('aiWorkspace.resetConfirm')}
                  onConfirm={onReset}
                  okText={t('common.confirm')}
                  cancelText={t('common.cancel')}
                >
                  <Button type="text" size="small" icon={<ReloadOutlined />} danger>
                    {t('aiWorkspace.reset')}
                  </Button>
                </Popconfirm>
              </div>
              <div className={styles.metrics}>
                {SESSION_CARD_DATA.map((item) => (
                  <StatCard
                    key={item.key}
                    title={t(`aiWorkspace.${item.label}`)}
                    value={formatTokens(cumulativeStats[item.key], language)}
                    suffix={t('aiWorkspace.entriesUnit', { count: cumulativeStats[item.key] })}
                    color={item.color}
                  />
                ))}
              </div>
              <div className={styles.usage}>
                <h3>
                  {t('aiWorkspace.tokenUsage')} ·{' '}
                  {formatTokens(cumulativeStats.token_stats.total_tokens, language)}
                </h3>
              </div>
              <CostBreakdown
                cost={cumulativeStats.token_stats.cost}
                language={language}
                unpricedRequests={cumulativeStats.token_stats.unpriced_requests}
              />
            </>
          ),
        },
      ]}
    />
  );
});
