import { memo, useMemo, type ReactNode } from 'react';
import { FileTextOutlined } from '@ant-design/icons';
import { Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { useFileFormat, useFileMetadata } from '../hooks/useFileFormat';
import { useTranslationStore } from '../store/useTranslationStore';
import styles from './TranslationWorkspace.module.css';

interface FileInfoBarProps {
  filePath?: string | null;
  dirty?: boolean;
  children?: ReactNode;
}

export const FileInfoBar = memo(function FileInfoBar({
  filePath,
  dirty,
  children,
}: FileInfoBarProps) {
  const { t } = useTranslation();
  const isPo = filePath?.toLowerCase().endsWith('.po');
  const document = useTranslationStore((state) =>
    isPo && state.currentFilePath === filePath ? state.document : null
  );
  const poEntryCount = useMemo(
    () => document?.entries.reduce((count, entry) => count + (entry.obsolete ? 0 : 1), 0),
    [document]
  );
  const metadataPath = isPo ? null : filePath;
  const { format, isLoading: loadingFormat } = useFileFormat(metadataPath);
  const { metadata, isLoading: loadingMeta } = useFileMetadata(metadataPath);
  const entryCount = !filePath ? undefined : isPo ? poEntryCount : metadata?.total_entries;

  return (
    <header className={styles.fileBar}>
      <FileTextOutlined className={styles.fileIcon} aria-hidden="true" />
      <Space className={styles.fileInfo} size="small" separator={<span aria-hidden="true">·</span>}>
        <h2 className={styles.fileName} title={filePath ?? undefined}>
          {filePath?.split(/[/\\]/).pop() || t('workspace.title')}
        </h2>
        {!filePath || isPo ? 'PO' : loadingFormat ? t('common.loading') : format?.toUpperCase()}
        {filePath && !isPo && loadingMeta ? (
          t('common.loading')
        ) : entryCount !== undefined ? (
          <span>{t('workspace.entryCount', { count: entryCount })}</span>
        ) : null}
      </Space>
      {dirty && (
        <span className={styles.unsaved} role="status">
          {t('document.unsaved')}
        </span>
      )}
      {children}
    </header>
  );
});
