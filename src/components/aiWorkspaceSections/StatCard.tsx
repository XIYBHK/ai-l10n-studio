import { memo } from 'react';
import { CSS_COLORS } from '../../hooks/useCssColors';
import type { StatCardProps } from './types';
import styles from './Stats.module.css';

export const StatCard = memo(function StatCard({
  title,
  value,
  suffix,
  icon,
  color,
  size = 'normal',
}: StatCardProps) {
  const valueColor = color ? CSS_COLORS[color as keyof typeof CSS_COLORS] : undefined;
  return (
    <div className={`${styles.metric} ${size === 'large' ? styles.largeMetric : ''}`}>
      <div className={styles.metricLabel}>
        {icon}
        {title}
      </div>
      <div
        className={styles.metricValue}
        style={{ color: color === 'brandPrimary' ? 'var(--color-accentText)' : valueColor }}
      >
        {value}
        {suffix && <span className={styles.metricUnit}>{suffix}</span>}
      </div>
    </div>
  );
});
