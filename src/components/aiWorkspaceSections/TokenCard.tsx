import { memo } from 'react';
import styles from './Stats.module.css';

export const TokenCard = memo(function TokenCard({
  label,
  value,
}: {
  label: string;
  value: string;
}) {
  return (
    <div className={styles.token}>
      <div>{label}</div>
      <strong>{value}</strong>
    </div>
  );
});
