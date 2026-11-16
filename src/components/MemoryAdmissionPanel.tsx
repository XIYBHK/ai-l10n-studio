import { useEffect, useMemo, useRef, useState } from 'react';
import { App, Button, Checkbox, Pagination, Tag } from 'antd';
import { DatabaseOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { canonicalTargetLanguage } from '../utils/translationMemory';
import { useSupportedLanguages } from '../hooks/useLanguage';
import type { MemoryCandidate } from '../utils/memoryAdmission';
import styles from './MemoryAdmissionPanel.module.css';

function readableContext(context: string | null): string {
  if (!context) return '';
  try {
    const value: unknown = JSON.parse(context);
    if (
      Array.isArray(value) &&
      value.length === 2 &&
      (value[0] === null || typeof value[0] === 'string') &&
      Array.isArray(value[1]) &&
      value[1].every((item) => typeof item === 'string')
    ) {
      return [value[0], ...value[1]].filter(Boolean).join(' · ');
    }
  } catch {
    return context;
  }
  return context;
}

export interface MemoryAdmissionPanelProps {
  candidates: MemoryCandidate[];
  onConfirm: (entryIndices: number[]) => Promise<void>;
  onCancel: () => void;
}

const PAGE_SIZE = 5;

export function MemoryAdmissionPanel({
  candidates,
  onConfirm,
  onCancel,
}: MemoryAdmissionPanelProps) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { languages } = useSupportedLanguages();
  const [selectedKeys, setSelectedKeys] = useState<number[]>([]);
  const [page, setPage] = useState(1);
  const [submitting, setSubmitting] = useState(false);
  const seenKeys = useRef(new Set<number>());
  const candidateKeys = useMemo(
    () => new Set(candidates.map((item) => item.entryIndex)),
    [candidates]
  );

  useEffect(() => {
    const additions = candidates
      .filter((item) => !seenKeys.current.has(item.entryIndex))
      .map((item) => item.entryIndex);
    setSelectedKeys((keys) => [...keys.filter((key) => candidateKeys.has(key)), ...additions]);
    seenKeys.current = candidateKeys;
    setPage((value) => Math.min(value, Math.max(1, Math.ceil(candidates.length / PAGE_SIZE))));
  }, [candidates, candidateKeys]);

  const selectedIndices = selectedKeys.filter((index) => candidateKeys.has(index));
  const language = candidates[0]?.language ?? '';
  const languageName =
    languages.find(
      (item) => canonicalTargetLanguage(item.code) === canonicalTargetLanguage(language)
    )?.display_name ?? canonicalTargetLanguage(language);
  const handleConfirm = async () => {
    if (!selectedIndices.length || submitting) return;
    setSubmitting(true);
    try {
      await onConfirm(selectedIndices);
    } catch (error) {
      message.error(
        t('memoryAdmission.failed', {
          error: error instanceof Error ? error.message : String(error),
        })
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <section
      className={styles.panel}
      aria-labelledby="memory-admission-title"
      data-testid="memory-admission-panel"
    >
      <header className={styles.heading}>
        <DatabaseOutlined aria-hidden="true" />
        <h3 id="memory-admission-title">{t('memoryAdmission.title')}</h3>
        <Tag>{languageName}</Tag>
      </header>
      <p className={styles.description}>{t('memoryAdmission.description')}</p>
      <div className={styles.selection}>
        <Checkbox
          checked={!!candidates.length && selectedIndices.length === candidates.length}
          indeterminate={selectedIndices.length > 0 && selectedIndices.length < candidates.length}
          disabled={submitting || !candidates.length}
          onChange={(event) => setSelectedKeys(event.target.checked ? [...candidateKeys] : [])}
        >
          {t('memoryAdmission.selectAll')}
        </Checkbox>
        <span>{t('memoryAdmission.selectedCount', { count: selectedIndices.length })}</span>
      </div>
      <div className={styles.list} role="list" aria-label={t('memoryAdmission.title')}>
        {candidates.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE).map((candidate) => {
          const context = readableContext(candidate.context);
          return (
            <div
              className={styles.candidate}
              key={candidate.entryIndex}
              role="listitem"
              data-memory-entry-index={candidate.entryIndex}
              data-selected={selectedIndices.includes(candidate.entryIndex)}
            >
              <Checkbox
                aria-label={t('memoryAdmission.selectCandidate', {
                  index: candidate.entryIndex + 1,
                  source: candidate.source,
                })}
                checked={selectedIndices.includes(candidate.entryIndex)}
                disabled={submitting}
                onChange={(event) =>
                  setSelectedKeys((keys) =>
                    event.target.checked
                      ? [...keys, candidate.entryIndex]
                      : keys.filter((key) => key !== candidate.entryIndex)
                  )
                }
              />
              <div className={styles.text}>
                <div className={styles.source}>{candidate.source}</div>
                <div className={styles.translation}>{candidate.translation}</div>
                {context && (
                  <div className={styles.context} title={context}>
                    {context}
                  </div>
                )}
              </div>
            </div>
          );
        })}
        {!candidates.length && <span>{t('memoryAdmission.empty')}</span>}
      </div>
      {candidates.length > PAGE_SIZE && (
        <Pagination
          simple
          size="small"
          current={page}
          pageSize={PAGE_SIZE}
          total={candidates.length}
          onChange={setPage}
          disabled={submitting}
        />
      )}
      <div className={styles.actions}>
        <Button size="small" onClick={onCancel} disabled={submitting}>
          {t('memoryAdmission.cancel')}
        </Button>
        <Button
          size="small"
          type="primary"
          loading={submitting}
          disabled={!selectedIndices.length}
          onClick={handleConfirm}
        >
          {t('memoryAdmission.confirm')}
        </Button>
      </div>
    </section>
  );
}
