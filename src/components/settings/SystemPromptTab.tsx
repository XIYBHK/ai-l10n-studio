import { useEffect, useState } from 'react';
import { App, Form, Input, Button } from 'antd';
import { UndoOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { systemPromptCommands } from '../../services/aiCommands';
import { useSystemPrompt } from '../../hooks/useConfig';
import { useAsync } from '../../hooks/useAsync';
import { createModuleLogger } from '../../utils/logger';
import styles from './Preferences.module.css';

const log = createModuleLogger('SystemPromptTab');

export function SystemPromptTab() {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const [form] = Form.useForm();
  const { prompt, mutate } = useSystemPrompt();
  const { execute: savePrompt, loading: saving } = useAsync(systemPromptCommands.set);
  const { execute: resetPrompt, loading: resetting } = useAsync(systemPromptCommands.reset);

  const [promptText, setPromptText] = useState<string>('');
  const [isModified, setIsModified] = useState(false);

  useEffect(() => {
    const promptValue = prompt || '';
    setPromptText(promptValue);
    form.setFieldsValue({ prompt: promptValue });
    setIsModified(false);
  }, [prompt, form]);

  async function handleSave(values: { prompt: string }) {
    try {
      await savePrompt(values.prompt);
      message.success(t('messages.systemPromptSaved'));
      mutate();
      setIsModified(false);
      log.info('系统提示词已保存', { length: values.prompt.length });
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : t('settings.systemPrompt.saveFailed');
      message.error(errorMsg);
      log.error('保存系统提示词失败', { error });
    }
  }

  async function handleReset() {
    try {
      await resetPrompt();
      message.success(t('messages.systemPromptReset'));
      mutate();
      setIsModified(false);
      log.info('系统提示词已重置');
    } catch (error) {
      const errorMsg =
        error instanceof Error ? error.message : t('settings.systemPrompt.resetFailed');
      message.error(errorMsg);
      log.error('重置系统提示词失败', { error });
    }
  }

  function handlePromptChange(e: React.ChangeEvent<HTMLTextAreaElement>) {
    const value = e.target.value;
    setPromptText(value);
    setIsModified(value !== (prompt || ''));
  }

  return (
    <section className={styles.page} aria-labelledby="system-prompt-title">
      <h3 id="system-prompt-title" className={styles.title}>
        {t('settings.systemPrompt.title')}
      </h3>
      <p className={styles.description}>{t('settings.systemPrompt.description')}</p>
      <Form form={form} layout="vertical" onFinish={handleSave} className={styles.form}>
        <Form.Item
          label={t('settings.systemPrompt.label')}
          name="prompt"
          rules={[{ required: true, message: t('settings.systemPrompt.required') }]}
        >
          <Input.TextArea
            value={promptText}
            onChange={handlePromptChange}
            placeholder={t('settings.systemPrompt.placeholder')}
            rows={12}
            style={{ fontFamily: 'var(--mono-font)', fontSize: 'var(--font-size-sm)' }}
          />
        </Form.Item>

        <Form.Item>
          <div className={styles.actions}>
            <Button type="primary" htmlType="submit" loading={saving} disabled={!isModified}>
              {t('common.save')}
            </Button>
            <Button icon={<UndoOutlined />} onClick={handleReset} loading={resetting}>
              {t('settings.systemPrompt.reset')}
            </Button>
          </div>
        </Form.Item>
      </Form>
    </section>
  );
}

export default SystemPromptTab;
