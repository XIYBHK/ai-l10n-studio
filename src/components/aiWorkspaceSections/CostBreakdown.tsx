import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import { DollarOutlined } from '@ant-design/icons';
import { formatCost } from '../../utils/formatters';
import type { CostBreakdownProps } from './types';
import styles from './Stats.module.css';

export const CostBreakdown = memo(function CostBreakdown({
  cost,
  language,
  unpricedRequests = 0,
}: CostBreakdownProps) {
  const { t } = useTranslation();
  const unknown = cost === null || (cost === 0 && unpricedRequests > 0);
  return (
    <div className={styles.cost} data-testid="cost-estimate">
      <div className={styles.costHeading}>
        <span>
          <DollarOutlined aria-hidden="true" /> {t('aiWorkspace.estimatedCost')}
        </span>
        <strong className={styles.costValue} data-unknown={unknown}>
          {unknown ? t('modelSettings.costUnknown') : formatCost(cost ?? 0, language)}
        </strong>
      </div>
      {unpricedRequests > 0 && (
        <p className={styles.costNote}>
          {t('modelSettings.unpricedRequests', { count: unpricedRequests })}
          {!unknown && ` · ${t('aiWorkspace.partialEstimate')}`}
        </p>
      )}
      <p className={styles.costNote}>{t('aiWorkspace.estimateBasis')}</p>
    </div>
  );
});
