import { useState } from 'react';
import { App, Button, Card, Form, Input, Space } from 'antd';
import { CheckCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { QUICK_PROVIDER_OPTIONS, createPresetProfile } from '../../config/modelPresets';
import { modelConfigurationCommands } from '../../services/aiCommands';
import type { ModelProviderProfile, ModelProviderSummary } from '../../types/aiProvider';
import type { ProviderInfo } from '../../types/generated/ProviderInfo';
import { createModuleLogger } from '../../utils/logger';
import styles from './AIConfigTab.module.css';

const log = createModuleLogger('QuickProviderSetup');

interface Props {
  catalog: ProviderInfo[];
  providers: ModelProviderSummary[];
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onSaved: () => Promise<unknown>;
  onAdvanced: (profile: ModelProviderProfile, apiKey: string) => void;
}

export function QuickProviderSetup({
  catalog,
  providers,
  disabled,
  onBusyChange,
  onSaved,
  onAdvanced,
}: Props) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [selectedId, setSelectedId] = useState<string>();
  const [form] = Form.useForm<{ apiKey: string }>();
  const presets = QUICK_PROVIDER_OPTIONS.flatMap(({ id, labelKey }) => {
    const provider = catalog.find((item) => item.id === id);
    return provider ? [{ ...provider, labelKey }] : [];
  });
  const preset = presets.find(({ id }) => id === selectedId);

  const save = async ({ apiKey }: { apiKey: string }) => {
    if (!preset) return;
    onBusyChange(true);
    try {
      const profile = createPresetProfile(preset, t(preset.labelKey), providers);
      await modelConfigurationCommands.saveProvider(profile, apiKey.trim(), preset.default_model);
      await onSaved();
      form.resetFields();
      setSelectedId(undefined);
      message.success(t('modelSettings.quick.saved'));
    } catch (cause) {
      log.error('quick provider setup failed', cause);
      message.error(t('settings.saveFailed'));
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <Card size="small" title={t('modelSettings.quick.title')}>
      <p className={styles.quickDescription}>{t('modelSettings.quick.description')}</p>
      <div className={styles.presetGrid}>
        {presets.map((item) => (
          <Button
            key={item.id}
            className={styles.presetButton}
            type="default"
            data-selected={selectedId === item.id}
            aria-pressed={selectedId === item.id}
            disabled={disabled}
            onClick={() => {
              form.resetFields();
              setSelectedId(item.id);
            }}
          >
            <span>{t(item.labelKey)}</span>
            <span className={styles.presetModel}>{item.default_model}</span>
            {selectedId === item.id && (
              <CheckCircleOutlined className={styles.presetCheck} aria-hidden="true" />
            )}
          </Button>
        ))}
      </div>
      {preset && (
        <Form form={form} layout="vertical" onFinish={(values) => void save(values)}>
          <p className={styles.quickEndpoint}>{preset.default_url}</p>
          <Form.Item
            name="apiKey"
            label={t('modelSettings.apiKey')}
            extra={t(
              preset.id === 'qwen'
                ? 'modelSettings.quick.qwenKeyHelp'
                : 'modelSettings.quick.keyHelp'
            )}
            rules={[
              { required: true, whitespace: true, message: t('modelSettings.quick.keyRequired') },
            ]}
          >
            <Input.Password autoComplete="new-password" disabled={disabled} />
          </Form.Item>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={disabled}>
              {t('modelSettings.quick.saveAndUse')}
            </Button>
            <Button
              disabled={disabled}
              onClick={() =>
                onAdvanced(
                  createPresetProfile(preset, t(preset.labelKey), providers),
                  form.getFieldValue('apiKey')?.trim() || ''
                )
              }
            >
              {t('modelSettings.quick.advanced')}
            </Button>
          </Space>
        </Form>
      )}
    </Card>
  );
}
