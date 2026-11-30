import { Button, Checkbox, Collapse, Form, Input, InputNumber, Select, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { emptyModel, type useProviderEditor } from '../../hooks/useProviderEditor';
import type { ModelApi, ModelDefinition, ModelProviderSummary } from '../../types/aiProvider';
import styles from './AIConfigTab.module.css';

interface Props {
  editor: NonNullable<ReturnType<typeof useProviderEditor>['editor']>;
  providers: ModelProviderSummary[];
  busy: boolean;
  t: TFunction;
}

export function ProviderEditor({ editor, providers, busy, t }: Props) {
  const {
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
  } = editor;
  const existing = providers.find((provider) => provider.profile.id === editing.id);

  return (
    <section className={styles.providerEditor}>
      <h4 className={styles.groupTitle}>
        {t(existing ? 'modelSettings.editProvider' : 'modelSettings.newProvider')}
      </h4>
      <Form form={form} layout="vertical" initialValues={editing} onFinish={() => void save()}>
        <div className={styles.fieldGrid}>
          <Form.Item
            name="id"
            label={t('modelSettings.providerId')}
            rules={[
              { required: true },
              { pattern: /^[a-z][a-z0-9-]*$/, message: t('modelSettings.idRule') },
              {
                validator: (_, value: string) =>
                  !existing && providers.some((provider) => provider.profile.id === value)
                    ? Promise.reject(new Error(t('modelSettings.duplicateId')))
                    : Promise.resolve(),
              },
            ]}
          >
            <Input disabled={!!existing} autoComplete="off" placeholder="my-provider" />
          </Form.Item>
          <Form.Item
            name="displayName"
            label={t('modelSettings.displayName')}
            rules={[{ required: true, whitespace: true }]}
          >
            <Input />
          </Form.Item>
          <Form.Item name="api" label={t('modelSettings.api')} rules={[{ required: true }]}>
            <Select
              options={(
                ['openai-completions', 'openai-responses', 'anthropic-messages'] as ModelApi[]
              ).map((value) => ({ value, label: value }))}
            />
          </Form.Item>
          <Form.Item
            name="baseUrl"
            label={t('modelSettings.baseUrl')}
            rules={[{ required: true }, { type: 'url' }]}
          >
            <Input placeholder="https://api.example.com/v1" />
          </Form.Item>
        </div>
        <Form.Item
          label={t('modelSettings.apiKey')}
          htmlFor="model-api-key"
          extra={t(
            existing?.hasApiKey ? 'modelSettings.keepApiKey' : 'modelSettings.optionalApiKey'
          )}
        >
          <Input.Password
            id="model-api-key"
            disabled={clearKey}
            autoComplete="new-password"
            value={apiKey}
            onChange={(event) => setApiKey(event.target.value)}
          />
          {existing?.hasApiKey && (
            <Checkbox checked={clearKey} onChange={(event) => setClearKey(event.target.checked)}>
              {t('modelSettings.clearKey')}
            </Checkbox>
          )}
        </Form.Item>
        <div className={styles.modelHeader}>
          <span className={styles.label}>{t('modelSettings.models')}</span>
          <Button size="small" loading={busy} onClick={() => void discover()}>
            {t('modelSettings.discover')}
          </Button>
        </div>
        <Form.List
          name="models"
          rules={[
            {
              validator: (_, models: ModelDefinition[]) =>
                models?.length
                  ? Promise.resolve()
                  : Promise.reject(new Error(t('modelSettings.requireModel'))),
            },
          ]}
        >
          {(fields, { add, remove }, { errors }) => (
            <>
              <div className={styles.columnLabels} aria-hidden="true">
                <span>{t('modelSettings.modelId')}</span>
                <span>{t('modelSettings.modelName')}</span>
                <span>{t('modelSettings.contextWindow')}</span>
                <span>{t('modelSettings.maxTokens')}</span>
                <span />
              </div>
              {fields.map(({ key, name }) => (
                <div className={styles.modelRow} key={key}>
                  <Form.Item name={[name, 'id']} rules={[{ required: true, whitespace: true }]}>
                    <Input
                      aria-label={t('modelSettings.modelId')}
                      placeholder={t('modelSettings.modelId')}
                    />
                  </Form.Item>
                  <Form.Item name={[name, 'name']}>
                    <Input
                      aria-label={t('modelSettings.modelName')}
                      placeholder={t('modelSettings.modelName')}
                    />
                  </Form.Item>
                  <Form.Item name={[name, 'contextWindow']}>
                    <InputNumber
                      min={1}
                      precision={0}
                      aria-label={t('modelSettings.contextWindow')}
                      placeholder={t('modelSettings.contextWindow')}
                    />
                  </Form.Item>
                  <Form.Item name={[name, 'maxTokens']}>
                    <InputNumber
                      min={1}
                      precision={0}
                      aria-label={t('modelSettings.maxTokens')}
                      placeholder={t('modelSettings.maxTokens')}
                    />
                  </Form.Item>
                  <Button
                    aria-label={t('modelSettings.removeModel')}
                    disabled={busy}
                    icon={<DeleteOutlined />}
                    onClick={() => remove(name)}
                  />
                </div>
              ))}
              <Form.ErrorList errors={errors} />
              <Button type="dashed" icon={<PlusOutlined />} onClick={() => add(emptyModel())}>
                {t('modelSettings.addModel')}
              </Button>
            </>
          )}
        </Form.List>
        <Collapse
          className={styles.proxy}
          size="small"
          items={[
            {
              key: 'proxy',
              label: t('modelSettings.proxy'),
              children: (
                <>
                  <Form.Item name={['proxy', 'enabled']} valuePropName="checked">
                    <Checkbox>{t('modelSettings.enableProxy')}</Checkbox>
                  </Form.Item>
                  <div className={styles.fieldGrid}>
                    <Form.Item
                      name={['proxy', 'host']}
                      label={t('modelSettings.proxyHost')}
                      rules={[{ required: proxyEnabled }]}
                    >
                      <Input disabled={!proxyEnabled} placeholder="127.0.0.1" />
                    </Form.Item>
                    <Form.Item
                      name={['proxy', 'port']}
                      label={t('modelSettings.proxyPort')}
                      rules={[{ required: proxyEnabled }]}
                    >
                      <InputNumber disabled={!proxyEnabled} min={1} max={65535} precision={0} />
                    </Form.Item>
                  </div>
                </>
              ),
            },
          ]}
        />
        <div className={styles.actions}>
          <Space wrap>
            <Button type="primary" htmlType="submit" loading={busy}>
              {t('modelSettings.save')}
            </Button>
            <Button disabled={busy} onClick={cancel}>
              {t('common.cancel')}
            </Button>
          </Space>
          <Space wrap>
            <Select
              aria-label={t('modelSettings.testModel')}
              className={styles.testModel}
              value={testModel}
              placeholder={t('modelSettings.testModel')}
              onChange={setTestModel}
              options={(watchedModels ?? editing.models)
                .filter((model) => model.id)
                .map((model) => ({ value: model.id, label: model.id }))}
            />
            <Button loading={busy} onClick={() => void test()}>
              {t('modelSettings.test')}
            </Button>
          </Space>
        </div>
      </Form>
    </section>
  );
}
