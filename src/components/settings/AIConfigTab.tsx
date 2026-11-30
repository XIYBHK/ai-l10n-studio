import { useEffect, useState } from 'react';
import { Alert, App, Button, Card, Empty, Popconfirm, Select, Space, Tag } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { aiProviderCommands, modelConfigurationCommands } from '../../services/aiCommands';
import { useModelConfiguration } from '../../hooks/useConfig';
import { emptyModel, useProviderEditor } from '../../hooks/useProviderEditor';
import type { ModelProviderProfile } from '../../types/aiProvider';
import type { ProviderInfo } from '../../types/generated/ProviderInfo';
import { createModuleLogger } from '../../utils/logger';
import styles from './AIConfigTab.module.css';
import { ProviderEditor } from './ProviderEditor';
import { QuickProviderSetup } from './QuickProviderSetup';

const log = createModuleLogger('AIConfigTab');
const emptyProfile = (): ModelProviderProfile => ({
  id: '',
  displayName: '',
  catalogProviderId: null,
  api: 'openai-completions',
  baseUrl: '',
  models: [emptyModel()],
  proxy: null,
});
interface Props {
  onProviderChange?: (providerId: string) => void;
}

export function AIConfigTab({ onProviderChange }: Props) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const { configuration, loading, error, mutate } = useModelConfiguration();
  const [catalog, setCatalog] = useState<ProviderInfo[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    aiProviderCommands
      .getAll()
      .then((providers) => {
        if (active) setCatalog(providers);
      })
      .catch((cause) => log.error('provider catalog failed', cause));
    return () => {
      active = false;
    };
  }, []);

  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    try {
      await action();
    } catch (cause) {
      log.error('model settings action failed', cause);
    } finally {
      setBusy(false);
    }
  };
  const { editor, edit, closeEditor, setApiKey } = useProviderEditor({
    t,
    message,
    mutate,
    run,
    onProviderChange,
  });

  const addBuiltin = (id: string) =>
    run(async () => {
      const item = catalog.find((provider) => provider.id === id);
      if (!item) return;
      let profile = {
        ...emptyProfile(),
        id: item.id,
        displayName: item.display_name,
        catalogProviderId: item.id,
        api: item.api,
        baseUrl: item.default_url,
      };
      if (configuration.providers.some((provider) => provider.profile.id === id)) {
        let suffix = 2;
        while (
          configuration.providers.some((provider) => provider.profile.id === id + '-' + suffix)
        )
          suffix++;
        profile = { ...profile, id: id + '-' + suffix };
      }
      profile.models = await modelConfigurationCommands.discoverModels(profile, null);
      edit(profile);
    });
  const options = configuration.providers.flatMap((provider) =>
    provider.profile.models.map((model) => ({
      value: JSON.stringify([provider.profile.id, model.id]),
      label: provider.profile.displayName + ' / ' + (model.name || model.id),
    }))
  );

  return (
    <div data-testid="ai-config-tab" className={styles.settings} aria-busy={busy}>
      <div className={styles.intro}>
        <h3>{t('modelSettings.title')}</h3>
        <p>{t('modelSettings.description')}</p>
      </div>
      {error && <Alert type="error" showIcon message={t('modelSettings.loadFailed')} />}
      {!editor && (
        <QuickProviderSetup
          catalog={catalog}
          providers={configuration.providers}
          disabled={busy || loading || !!error}
          onBusyChange={setBusy}
          onSaved={mutate}
          onAdvanced={(profile, key) => {
            edit(profile);
            setApiKey(key);
          }}
        />
      )}
      <label className={styles.label} htmlFor="default-model">
        {t('modelSettings.defaultModel')}
      </label>
      <Select
        id="default-model"
        aria-label={t('modelSettings.defaultModel')}
        loading={loading}
        disabled={busy}
        allowClear
        placeholder={t('modelSettings.selectDefault')}
        value={
          configuration.defaultModel
            ? JSON.stringify([
                configuration.defaultModel.providerId,
                configuration.defaultModel.modelId,
              ])
            : undefined
        }
        options={options}
        onChange={(value: string | undefined) =>
          void run(async () => {
            const pair: [string, string] | null = value ? JSON.parse(value) : null;
            await modelConfigurationCommands.setDefault(
              pair ? { providerId: pair[0], modelId: pair[1] } : null
            );
            await mutate();
          })
        }
      />
      {!configuration.providers.length && !editor && (
        <Empty description={t('modelSettings.empty')} image={Empty.PRESENTED_IMAGE_SIMPLE} />
      )}
      <div className={styles.providers}>
        {configuration.providers.map((provider) => (
          <Card
            className={styles.providerCard}
            key={provider.profile.id}
            size="small"
            title={provider.profile.displayName}
            extra={
              <Space>
                <Tag>
                  {t(provider.hasApiKey ? 'modelSettings.keyConfigured' : 'modelSettings.noKey')}
                </Tag>
                <Button size="small" disabled={busy} onClick={() => edit(provider.profile)}>
                  {t('common.edit')}
                </Button>
                <Popconfirm
                  title={t('modelSettings.confirmRemove')}
                  onConfirm={() =>
                    run(async () => {
                      await modelConfigurationCommands.removeProvider(provider.profile.id);
                      if (editor?.editing.id === provider.profile.id) closeEditor();
                      await mutate();
                    })
                  }
                >
                  <Button
                    size="small"
                    type="text"
                    className={styles.removeProvider}
                    disabled={busy}
                    aria-label={t('modelSettings.removeProvider', {
                      name: provider.profile.displayName,
                    })}
                    icon={<DeleteOutlined />}
                  />
                </Popconfirm>
              </Space>
            }
          >
            <div className={styles.endpoint}>
              {provider.profile.api} · {provider.profile.baseUrl}
            </div>
            <div className={styles.modelTags}>
              {provider.profile.models.map((model) => (
                <Tag key={model.id} variant="filled">
                  {model.name || model.id}
                </Tag>
              ))}
            </div>
          </Card>
        ))}
      </div>
      {editor ? (
        <ProviderEditor editor={editor} providers={configuration.providers} busy={busy} t={t} />
      ) : (
        <Space wrap>
          <Select<string>
            aria-label={t('modelSettings.addBuiltin')}
            value={undefined}
            disabled={busy}
            className={styles.builtin}
            placeholder={t('modelSettings.addBuiltin')}
            options={catalog.map((provider) => ({
              value: provider.id,
              label: provider.display_name,
            }))}
            onChange={(id) => void addBuiltin(id)}
          />
          <Button icon={<PlusOutlined />} disabled={busy} onClick={() => edit(emptyProfile())}>
            {t('modelSettings.addCustom')}
          </Button>
        </Space>
      )}
    </div>
  );
}
export default AIConfigTab;
