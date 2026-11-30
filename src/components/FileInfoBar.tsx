import { memo, useMemo } from 'react';
import { Space } from 'antd';
import { useTranslation } from 'react-i18next';
import { useFileFormat, useFileMetadata } from '../hooks/useFileFormat';
import { CSS_COLORS } from '../hooks/useCssColors';
import { useTranslationStore } from '../store/useTranslationStore';

interface FileInfoBarProps {
  filePath?: string | null;
}

export const FileInfoBar = memo(function FileInfoBar({ filePath }: FileInfoBarProps) {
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
  const entryCount = isPo ? poEntryCount : metadata?.total_entries;

  if (!filePath) {
    return null;
  }

  return (
    <div
      style={{
        padding: '8px 20px',
        borderTop: `1px solid ${CSS_COLORS.borderSecondary}`,
        backgroundColor: CSS_COLORS.bgPrimary,
        fontSize: 'var(--font-size-xs)',
        color: CSS_COLORS.textSecondary,
      }}
    >
      <Space size={12} separator={<span aria-hidden="true">·</span>} wrap>
        <span style={{ color: CSS_COLORS.textPrimary }}>{filePath.split(/[/\\]/).pop()}</span>
        {isPo ? 'PO' : loadingFormat ? t('common.loading') : format?.toUpperCase()}
        {!isPo && loadingMeta ? (
          t('common.loading')
        ) : entryCount !== undefined ? (
          <span>{t('workspace.entryCount', { count: entryCount })}</span>
        ) : null}
      </Space>
    </div>
  );
});
