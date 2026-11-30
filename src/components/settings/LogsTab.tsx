import { useCallback, useEffect, useRef, useState } from 'react';
import { Form, Select, InputNumber, Button, Alert, App } from 'antd';
import { useTranslation } from 'react-i18next';
import { configCommands } from '../../services/configCommands';
import type { AppConfig } from '../../types/tauri';
import { createModuleLogger } from '../../utils/logger';
import styles from './Preferences.module.css';

const log = createModuleLogger('LogsTab');
type LogSettings = Pick<AppConfig, 'logLevel' | 'logRetentionDays' | 'logMaxSize' | 'logMaxCount'>;

export function LogsTab() {
  const { t } = useTranslation();
  const [form] = Form.useForm<LogSettings>();
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const { message } = App.useApp();
  const loadGeneration = useRef(0);

  const loadConfig = useCallback(() => {
    const generation = ++loadGeneration.current;
    setLoadError(false);
    setLoaded(false);
    configCommands
      .get()
      .then((config) => {
        if (generation !== loadGeneration.current) return;
        form.setFieldsValue({
          logLevel: config.logLevel || 'info',
          logRetentionDays: config.logRetentionDays ?? 7,
          logMaxSize: config.logMaxSize ?? 128,
          logMaxCount: config.logMaxCount ?? 8,
        });
        setLoaded(true);
        log.debug('日志配置已加载', config);
      })
      .catch((err) => {
        log.error('加载日志配置失败:', err);
        if (generation === loadGeneration.current) setLoadError(true);
      });
  }, [form]);

  useEffect(() => {
    loadConfig();
    return () => {
      ++loadGeneration.current;
    };
  }, [loadConfig]);

  async function handleSave(values: LogSettings) {
    if (!loaded) return;
    setLoading(true);
    try {
      await configCommands.update(values);
      message.success(t('messages.logSettingsSaved'));
      log.info('日志设置已保存', values);
    } catch (error) {
      const errorMsg = error instanceof Error ? error.message : t('settings.saveFailed');
      message.error(errorMsg);
      log.error('保存日志设置失败', { error });
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className={styles.page} aria-labelledby="logs-title">
      <h3 id="logs-title" className={styles.title}>
        {t('settings.tabs.logs')}
      </h3>
      <p className={styles.description}>{t('settings.logs.description')}</p>
      {loadError && (
        <Alert
          type="error"
          showIcon
          title={t('settings.logs.loadFailed')}
          action={
            <Button size="small" onClick={loadConfig}>
              {t('common.retry')}
            </Button>
          }
          style={{ marginBottom: 'var(--space-4)' }}
        />
      )}

      <Form<LogSettings>
        form={form}
        layout="vertical"
        onFinish={handleSave}
        disabled={!loaded}
        className={styles.logForm}
      >
        <Form.Item<LogSettings>
          label={t('settings.logs.level')}
          name="logLevel"
          tooltip={t('settings.logs.levelHelp')}
        >
          <Select>
            <Select.Option value="debug">{t('settings.logs.debug')}</Select.Option>
            <Select.Option value="info">{t('settings.logs.info')}</Select.Option>
            <Select.Option value="warn">{t('settings.logs.warn')}</Select.Option>
            <Select.Option value="error">{t('settings.logs.error')}</Select.Option>
          </Select>
        </Form.Item>

        <Form.Item<LogSettings>
          label={t('settings.logs.retention')}
          name="logRetentionDays"
          tooltip={t('settings.logs.retentionHelp')}
        >
          <InputNumber min={0} max={365} style={{ width: '100%' }} />
        </Form.Item>

        <Form.Item<LogSettings>
          label={t('settings.logs.size')}
          name="logMaxSize"
          tooltip={t('settings.logs.sizeHelp')}
        >
          <InputNumber min={64} max={1024} style={{ width: '100%' }} />
        </Form.Item>

        <Form.Item<LogSettings>
          label={t('settings.logs.count')}
          name="logMaxCount"
          tooltip={t('settings.logs.countHelp')}
        >
          <InputNumber min={1} max={50} style={{ width: '100%' }} />
        </Form.Item>

        <Form.Item>
          <Button type="primary" htmlType="submit" loading={loading} disabled={!loaded}>
            {t('common.save')}
          </Button>
        </Form.Item>
      </Form>
    </section>
  );
}

export default LogsTab;
