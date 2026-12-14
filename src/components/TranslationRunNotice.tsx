import { Alert, Button, Space } from 'antd';
import { useTranslation } from 'react-i18next';
import type { InterruptedTranslation } from '../types/translationRun';
import styles from './TranslationRunNotice.module.css';

interface TranslationRunNoticeProps {
  run: InterruptedTranslation;
  busy?: boolean;
  onSelect: (index: number) => void;
  onResume: () => void;
  onDismiss: () => void;
}

export function TranslationRunNotice({
  run,
  busy,
  onSelect,
  onResume,
  onDismiss,
}: TranslationRunNoticeProps) {
  const { t } = useTranslation();
  const counts = run.failure
    ? t('translationRun.counts', {
        completed: run.completed,
        failed: run.failure.batch_end - run.failure.batch_start,
        notStarted: run.attempted - run.failure.batch_end,
      })
    : t('translationRun.unknownCounts', {
        completed: run.completed,
        remaining: run.attempted - run.completed,
      });

  return (
    <Alert
      className={styles.notice}
      type={run.cancelled ? 'info' : 'warning'}
      showIcon
      title={t(run.cancelled ? 'translationRun.cancelled' : 'translationRun.interrupted')}
      description={
        <Space orientation="vertical" size={4}>
          <span>{counts}</span>
          {run.reason && <span className={styles.reason}>{run.reason}</span>}
          {run.failure && !run.locations.length && (
            <span>
              {t('translationRun.batchRange', {
                start: run.failure.batch_start + 1,
                end: run.failure.batch_end,
              })}
            </span>
          )}
          <Space wrap size="small">
            {run.locations.length > 0 && (
              <div className={styles.locations}>
                <Space wrap size="small">
                  {run.locations.map(({ entryIndex, pluralIndex, line }) => (
                    <Button
                      key={entryIndex + ':' + (pluralIndex ?? '')}
                      type="link"
                      size="small"
                      disabled={busy}
                      onClick={() => onSelect(entryIndex)}
                    >
                      {t('translationRun.entry', { index: entryIndex + 1 })}
                      {line > 0 && ' · ' + t('translationRun.line', { line })}
                      {pluralIndex !== null &&
                        ' · ' + t('editor.pluralForm', { index: pluralIndex })}
                    </Button>
                  ))}
                </Space>
              </div>
            )}
            {run.remaining.length > 0 && (
              <Button size="small" onClick={onResume} disabled={busy}>
                {t('translationRun.resume')}
              </Button>
            )}
          </Space>
        </Space>
      }
      closable={{ closeIcon: true, 'aria-label': t('translationRun.dismiss'), onClose: onDismiss }}
    />
  );
}
