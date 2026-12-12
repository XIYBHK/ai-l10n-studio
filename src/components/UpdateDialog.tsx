import { Alert, Button, Flex, Modal, Progress, Switch, Typography } from 'antd';
import { CloudDownloadOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { version } from '../../package.json';
import type { useAppUpdates } from '../hooks/useAppUpdates';
import { selectDocumentDirty, useTranslationStore } from '../store/useTranslationStore';

export function UpdateDialog({ updates }: { updates: ReturnType<typeof useAppUpdates> }) {
  const { t, i18n } = useTranslation();
  const dirty = useTranslationStore(selectDocumentDirty);
  const { phase, update, automatic, manual, error, percent } = updates;
  const busy = ['checking', 'downloading', 'installing'].includes(phase);
  const action = !update
    ? 'check'
    : manual
      ? 'release'
      : phase === 'ready'
        ? dirty
          ? 'saveInstall'
          : 'install'
        : 'download';
  const localized = update?.rawJson?.[i18n.language.startsWith('zh') ? 'notes_zh' : 'notes_en'];
  const notes = typeof localized === 'string' ? localized : update?.body;
  return (
    <Modal
      open
      centered
      width={480}
      title={t('updates.title')}
      onCancel={updates.close}
      closable={phase !== 'installing'}
      keyboard={phase !== 'installing'}
      maskClosable={phase !== 'installing'}
      footer={
        <Flex gap="small" justify="end" wrap>
          {update && !busy && (
            <Button type="text" onClick={updates.skip}>
              {t('updates.skip')}
            </Button>
          )}
          {phase !== 'installing' && (
            <Button onClick={updates.close}>{t(update ? 'updates.later' : 'common.close')}</Button>
          )}
          <Button
            type="primary"
            loading={busy}
            onClick={updates.proceed}
            data-testid="update-action"
          >
            {t(`updates.${busy ? phase : action}`)}
          </Button>
        </Flex>
      }
    >
      <Flex vertical gap="middle">
        <Flex align="center" gap="small">
          <CloudDownloadOutlined />
          <Typography.Text strong>
            AI L10n Studio　v{version}
            {update && ' → v' + update.version}
          </Typography.Text>
        </Flex>
        {update && notes && (
          <div style={{ whiteSpace: 'pre-line', maxHeight: 210, overflow: 'auto' }}>{notes}</div>
        )}
        {phase === 'latest' && (
          <Typography.Text type="success">{t('updates.latest')}</Typography.Text>
        )}
        {manual && update && (
          <Typography.Text type="secondary">{t('updates.manual')}</Typography.Text>
        )}
        {phase === 'downloading' && percent !== undefined && (
          <Progress percent={percent} status="active" />
        )}
        {phase === 'ready' && (
          <Typography.Text type="success">{t('updates.verified')}</Typography.Text>
        )}
        {error && <Alert type="error" showIcon title={t(error)} />}
        <Flex justify="space-between" align="center">
          <Typography.Text type="secondary">{t('updates.automatic')}</Typography.Text>
          <Switch
            size="small"
            aria-label={t('updates.automatic')}
            checked={automatic}
            onChange={updates.toggle}
          />
        </Flex>
      </Flex>
    </Modal>
  );
}
