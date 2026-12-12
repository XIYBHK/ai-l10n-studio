import { ExclamationCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import type { QaIssue } from '../utils/qaChecker';
import styles from './EditorPane.module.css';

export function issueDetails(issue: QaIssue, t: TFunction): string[] {
  if (issue.type === 'newline') {
    return issue.detail.map(({ part, source, target }) =>
      t(`qa.newlineDetail.${part}`, { source, target })
    );
  }

  const details = (['missing', 'extra'] as const).flatMap((kind) => {
    const tokens = issue.detail[kind];
    if (!tokens.length) return [];
    const text = tokens
      .map(({ token, count }) => (count === 1 ? token : `${token} ×${count}`))
      .join(', ');
    return [t(`qa.${kind}`, { tokens: text })];
  });
  if (issue.type === 'html_tag' && issue.detail.unpaired) {
    details.push(t('qa.unpairedTag', { token: issue.detail.unpaired }));
  }
  if (issue.type === 'html_tag' && issue.detail.reordered) {
    details.push(t('qa.tagOrder'));
  }
  if (issue.type === 'placeholder' && issue.detail.outOfOrder) {
    details.push(t('qa.placeholderOrder', issue.detail.outOfOrder));
  }
  return details;
}

export function EditorPaneQaNotice({ issues }: { issues: QaIssue[] }) {
  const { t } = useTranslation();
  return (
    <div role="status" aria-atomic="false">
      {issues.length > 0 && (
        <ul className={styles.qaNotice} aria-label={t('qa.title')}>
          {issues.map((issue) => (
            <li key={issue.type} className={styles.qaIssue} data-severity={issue.severity}>
              <ExclamationCircleOutlined className={styles.qaIcon} aria-hidden="true" />
              <div>
                <strong>{t(issue.message)}</strong>
                <span className={styles.qaDetail}>{issueDetails(issue, t).join(' · ')}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
