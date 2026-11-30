import { useState } from 'react';
import { Form, type App } from 'antd';
import type { TFunction } from 'i18next';
import { modelConfigurationCommands } from '../services/aiCommands';
import type { ModelDefinition, ModelProviderProfile } from '../types/aiProvider';

export const emptyModel = (): ModelDefinition => ({
  id: '',
  name: null,
  contextWindow: null,
  maxTokens: null,
});

interface Options {
  t: TFunction;
  message: ReturnType<typeof App.useApp>['message'];
  mutate: () => Promise<unknown>;
  run: (action: () => Promise<void>) => Promise<void>;
  onProviderChange?: (providerId: string) => void;
}

export function useProviderEditor({ t, message, mutate, run, onProviderChange }: Options) {
  const [editing, setEditing] = useState<ModelProviderProfile | null>(null);
  const [apiKey, setApiKey] = useState('');
  const [clearKey, setClearKey] = useState(false);
  const [testModel, setTestModel] = useState<string>();
  const [form] = Form.useForm<ModelProviderProfile>();
  const watchedModels = Form.useWatch('models', form) as ModelDefinition[] | undefined;
  const proxyEnabled = Form.useWatch(['proxy', 'enabled'], form) === true;

  const edit = (profile: ModelProviderProfile) => {
    setEditing(profile);
    setApiKey('');
    setClearKey(false);
    setTestModel(profile.models[0]?.id);
    form.resetFields();
    form.setFieldsValue(profile);
    onProviderChange?.(profile.catalogProviderId ?? profile.id);
  };
  const readProfile = (): ModelProviderProfile => ({
    ...editing!,
    ...form.getFieldsValue(true),
    proxy: form.getFieldValue(['proxy', 'enabled'])
      ? {
          enabled: true,
          host: String(form.getFieldValue(['proxy', 'host']) ?? '').trim(),
          port: Number(form.getFieldValue(['proxy', 'port'])),
        }
      : null,
    models: ((form.getFieldValue('models') as ModelDefinition[] | undefined) ?? []).map(
      (model) => ({
        id: model.id.trim(),
        name: model.name?.trim() || null,
        contextWindow: model.contextWindow ?? null,
        maxTokens: model.maxTokens ?? null,
      })
    ),
  });
  const credential = () => (clearKey ? '' : apiKey.trim() || null);
  const save = () =>
    run(async () => {
      await form.validateFields();
      await modelConfigurationCommands.saveProvider(readProfile(), credential());
      await mutate();
      setEditing(null);
      setApiKey('');
      message.success(t('modelSettings.saved'));
    });
  const discover = () =>
    run(async () => {
      await form.validateFields(['id', 'displayName', 'baseUrl', 'api']);
      const discovered = await modelConfigurationCommands.discoverModels(
        readProfile(),
        credential()
      );
      const current = readProfile().models.filter((model) => model.id);
      const discoveredById = new Map(discovered.map((model) => [model.id, model]));
      const currentIds = new Set(current.map((model) => model.id));
      const merged = [
        ...current.map((model) => {
          const found = discoveredById.get(model.id);
          const contextWindow = model.contextWindow ?? found?.contextWindow ?? null;
          const maxTokens = found?.maxTokens ?? null;
          return found
            ? {
                ...model,
                name: model.name || found.name,
                contextWindow,
                maxTokens:
                  model.maxTokens ??
                  (maxTokens === null ? null : Math.min(maxTokens, contextWindow ?? maxTokens)),
              }
            : model;
        }),
        ...discovered.filter((model) => !currentIds.has(model.id)),
      ];
      form.setFieldValue('models', merged);
      setTestModel((previous) => previous || merged[0]?.id);
      message.success(t('modelSettings.discovered', { count: discovered.length }));
    });
  const test = () =>
    run(async () => {
      await form.validateFields();
      const profile = readProfile();
      const selected = profile.models.some((model) => model.id === testModel)
        ? testModel!
        : profile.models[0].id;
      const result = await modelConfigurationCommands.testProvider(profile, credential(), selected);
      if (result.success)
        message.success(t('modelSettings.connected', { ms: result.responseTimeMs }));
      else message.error(result.message);
    });

  const closeEditor = () => setEditing(null);
  const cancel = () => {
    setEditing(null);
    setApiKey('');
  };

  return {
    editor: editing
      ? {
          editing,
          form,
          watchedModels,
          proxyEnabled,
          apiKey,
          setApiKey,
          clearKey,
          setClearKey,
          testModel,
          setTestModel,
          save,
          discover,
          test,
          cancel,
        }
      : null,
    edit,
    closeEditor,
    setApiKey,
  };
}
