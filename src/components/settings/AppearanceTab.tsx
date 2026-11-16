import { Form, Select } from 'antd';
import { useLanguage, useSetLanguageAction } from '../../store';
import type { Language } from '../../store/useAppStore';
import { ThemeModeSwitch } from '../ThemeModeSwitch';
import { useTranslation } from 'react-i18next';
import styles from './Preferences.module.css';

const languageOptions: Array<{ value: Language; label: string }> = [
  { value: 'zh-CN', label: '简体中文' },
  { value: 'en-US', label: 'English' },
];

export function AppearanceTab() {
  const { t } = useTranslation();
  const language = useLanguage();
  const setLanguage = useSetLanguageAction();
  const [form] = Form.useForm();

  const handleLanguageChange = (value: Language) => {
    setLanguage(value);
  };

  return (
    <section className={styles.page} aria-labelledby="appearance-title">
      <h3 id="appearance-title" className={styles.title}>
        {t('settings.appearance.title')}
      </h3>
      <p className={styles.description}>{t('settings.appearance.description')}</p>
      <Form form={form} layout="vertical" className={styles.group}>
        <div className={styles.row}>
          <div>
            <div className={styles.rowLabel}>{t('settings.appearance.language')}</div>
            <div className={styles.rowDescription}>{t('settings.appearance.languageHelp')}</div>
          </div>
          <div className={styles.control}>
            <Select
              aria-label={t('settings.appearance.language')}
              value={language}
              onChange={handleLanguageChange}
              style={{ width: 160 }}
            >
              {languageOptions.map((option) => (
                <Select.Option key={option.value} value={option.value}>
                  {option.label}
                </Select.Option>
              ))}
            </Select>
          </div>
        </div>
        <div className={styles.row}>
          <div>
            <div className={styles.rowLabel}>{t('settings.appearance.theme')}</div>
            <div className={styles.rowDescription}>{t('settings.appearance.themeHelp')}</div>
          </div>
          <div className={styles.control}>
            <ThemeModeSwitch />
          </div>
        </div>
      </Form>
    </section>
  );
}

export default AppearanceTab;
