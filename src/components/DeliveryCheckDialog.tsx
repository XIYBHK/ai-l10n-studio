import { Alert, Button, Modal, Pagination, Segmented } from 'antd';
import { useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useTranslationStore } from '../store/useTranslationStore';
import { checkDelivery, type DeliveryGroup } from '../utils/deliveryCheck';
import styles from './DeliveryCheckDialog.module.css';

const groups: DeliveryGroup[] = ['untranslated', 'needsReview', 'qa'];
const pageSize = 5;

interface Props {
  open: boolean;
  onClose: () => void;
  afterClose: () => void;
  onSelectEntry: (index: number) => void;
  onSaveAs: (draft: boolean) => Promise<boolean> | void;
}

export default function DeliveryCheckDialog({
  open,
  onClose,
  afterClose,
  onSelectEntry,
  onSaveAs,
}: Props) {
  const { t } = useTranslation();
  const entries = useTranslationStore((state) => state.entries);
  const metadata = useTranslationStore((state) => state.document?.metadata);
  const drafts = useTranslationStore((state) => state.drafts);
  const report = useMemo(
    () => checkDelivery(entries, metadata ?? {}, drafts),
    [entries, metadata, drafts]
  );
  const [selection, setSelection] = useState<DeliveryGroup | null>(null);
  const [page, setPage] = useState(1);
  const [saving, setSaving] = useState(false);
  const action = useRef<(() => void) | null>(null);
  const selected =
    selection ??
    (report.groups.qa.length ? 'qa' : groups.find((group) => report.groups[group].length)) ??
    'untranslated';
  const rows = report.groups[selected];
  const currentPage = Math.min(page, Math.max(1, Math.ceil(rows.length / pageSize)));
  const offset = (currentPage - 1) * pageSize;

  async function saveAs() {
    if (saving) return;
    setSaving(true);
    try {
      if (await onSaveAs(!report.ready)) onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal
      title={t('deliveryCheck.title')}
      open={open}
      onCancel={() => {
        if (!saving) onClose();
      }}
      afterClose={() => {
        const jump = action.current;
        action.current = null;
        jump?.();
        afterClose();
      }}
      centered
      width={640}
      mask={{ closable: !saving }}
      closable={!saving}
      classNames={{ body: styles.body }}
      footer={[
        <Button key="close" onClick={onClose} disabled={saving}>
          {t('common.close')}
        </Button>,
        <Button
          key="saveAs"
          type="primary"
          onClick={() => void saveAs()}
          loading={saving}
          disabled={!report.total}
        >
          {t(report.ready ? 'deliveryCheck.saveCopy' : 'deliveryCheck.saveDraft')}
        </Button>,
      ]}
    >
      <Alert
        showIcon
        type={report.ready ? 'success' : 'info'}
        title={t(
          report.ready
            ? 'deliveryCheck.ready'
            : report.total
              ? 'deliveryCheck.incomplete'
              : 'deliveryCheck.noEntries'
        )}
        description={
          report.total
            ? t(report.ready ? 'deliveryCheck.next' : 'deliveryCheck.draftHint')
            : undefined
        }
      />
      <Segmented<DeliveryGroup>
        block
        aria-label={t('deliveryCheck.groups')}
        value={selected}
        onChange={(group) => {
          setSelection(group);
          setPage(1);
        }}
        options={groups.map((group) => ({
          value: group,
          label: t('deliveryCheck.count', {
            category: t(`deliveryCheck.${group}`),
            count: report.groups[group].length,
          }),
        }))}
      />
      {!rows.length ? (
        <p className={styles.empty}>{t('deliveryCheck.noIssues')}</p>
      ) : (
        <ul aria-label={t(`deliveryCheck.${selected}`)} className={styles.rows}>
          {rows.slice(offset, offset + pageSize).map(({ index, entry, issues }) => (
            <li key={index}>
              <button
                type="button"
                className={styles.row}
                title={entry.msgid}
                disabled={saving}
                onClick={() => {
                  action.current = () => onSelectEntry(index);
                  onClose();
                }}
              >
                <span className={styles.source}>{entry.msgid}</span>
                <span className={styles.detail}>
                  {issues !== undefined && t('qa.issueCount', { count: issues })}
                  {entry.line_start > 0 && (
                    <span>{t('workspace.editor.lineNumber', { count: entry.line_start })}</span>
                  )}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Pagination
        current={currentPage}
        pageSize={pageSize}
        total={rows.length}
        hideOnSinglePage
        showSizeChanger={false}
        size="small"
        onChange={setPage}
      />
    </Modal>
  );
}
