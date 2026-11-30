import { useState } from 'react';
import { App, Button, Form, Input, Select, Space } from 'antd';
import { CheckCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { QUICK_PROVIDER_OPTIONS, createPresetProfile } from '../../config/modelPresets';
import { modelConfigurationCommands } from '../../services/aiCommands';
import type {
  ModelDefinition,
  ModelProviderProfile,
  ModelProviderSummary,
} from '../../types/aiProvider';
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
  const [discovering, setDiscovering] = useState(false);
  const [discovery, setDiscovery] = useState<{ models: ModelDefinition[]; modelId: string }>();
  const [form] = Form.useForm<{ apiKey: string }>();
  const enteredKey = Form.useWatch('apiKey', form)?.trim() ?? '';
  const discoverLabel = t('modelSettings.discover');
  const presets = QUICK_PROVIDER_OPTIONS.flatMap(({ id, labelKey }) => {
    const provider = catalog.find((item) => item.id === id);
    return provider ? [{ ...provider, labelKey }] : [];
  });
  const preset = presets.find(({ id }) => id === selectedId);
  const profile = preset && createPresetProfile(preset, t(preset.labelKey), providers);
  const chosenModel = discovery?.models.find(({ id }) => id === discovery.modelId);
  const selectedProfile = profile && chosenModel ? { ...profile, models: [chosenModel] } : profile;

  const discover = async () => {
    if (!preset || !profile || !enteredKey || disabled) return;
    setDiscovering(true);
    onBusyChange(true);
    try {
      const models = await modelConfigurationCommands.discoverModels(profile, enteredKey);
      setDiscovery((current) => ({
        models,
        modelId:
          models.find(({ id }) => id === current?.modelId)?.id ??
          models.find(({ id }) => id === preset.default_model)?.id ??
          models[0].id,
      }));
      message.success(t('modelSettings.discovered', { count: models.length }));
    } catch (cause) {
      log.error('quick model discovery failed', cause);
    } finally {
      setDiscovering(false);
      onBusyChange(false);
    }
  };

  const save = async ({ apiKey }: { apiKey: string }) => {
    if (!selectedProfile || disabled) return;
    onBusyChange(true);
    try {
      await modelConfigurationCommands.saveProvider(
        selectedProfile,
        apiKey.trim(),
        selectedProfile.models[0].id
      );
      await onSaved();
      form.resetFields();
      setSelectedId(undefined);
      setDiscovery(undefined);
      message.success(t('modelSettings.quick.saved'));
    } catch (cause) {
      log.error('quick provider setup failed', cause);
      message.error(t('settings.saveFailed'));
    } finally {
      onBusyChange(false);
    }
  };

  return (
    <section>
      <h4 className={styles.groupTitle}>{t('modelSettings.quick.title')}</h4>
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
              setDiscovery(undefined);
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
        <Form
          form={form}
          layout="vertical"
          onFinish={(values) => void save(values)}
          onValuesChange={() => setDiscovery(undefined)}
        >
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
          {discovery && (
            <Form.Item label={t('modelSettings.defaultModel')} htmlFor="quick-default-model">
              <Select<string>
                id="quick-default-model"
                disabled={disabled}
                value={discovery.modelId}
                options={discovery.models.map(({ id, name }) => ({ value: id, label: name || id }))}
                onChange={(modelId) => setDiscovery({ ...discovery, modelId })}
              />
            </Form.Item>
          )}
          <Space wrap>
            <Button
              type="primary"
              htmlType="submit"
              disabled={disabled}
              loading={disabled && !discovering}
            >
              {t('modelSettings.quick.saveAndUse')}
            </Button>
            <Button
              aria-label={discoverLabel}
              aria-busy={discovering}
              disabled={disabled || !enteredKey}
              loading={discovering}
              onClick={() => void discover()}
            >
              {discoverLabel}
            </Button>
            <Button
              disabled={disabled}
              onClick={() => selectedProfile && onAdvanced(selectedProfile, enteredKey)}
            >
              {t('modelSettings.quick.advanced')}
            </Button>
          </Space>
        </Form>
      )}
    </section>
  );
}
