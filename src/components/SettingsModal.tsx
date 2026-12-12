/**
 * 设置窗口
 * 已拆解为多个独立的 Tab 组件
 */

import { Modal, Tabs } from 'antd';
import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ApiOutlined,
  FileTextOutlined,
  BgColorsOutlined,
  BellOutlined,
  InfoCircleOutlined,
} from '@ant-design/icons';
import AIConfigTab from './settings/AIConfigTab';
import SystemPromptTab from './settings/SystemPromptTab';
import AppearanceTab from './settings/AppearanceTab';
import NotificationTab from './settings/NotificationTab';
import LogsTab from './settings/LogsTab';
import styles from './settings/Preferences.module.css';
import libraryStyles from './LibraryManager.module.css';

interface SettingsModalProps {
  visible: boolean;
  onClose: () => void;
}

export function SettingsModal({ visible, onClose }: SettingsModalProps) {
  const { t } = useTranslation();
  const [isCompact, setIsCompact] = useState(false);

  useEffect(() => {
    const mediaQuery = window.matchMedia('(max-width: 1100px)');
    const update = () => setIsCompact(mediaQuery.matches);
    update();
    mediaQuery.addEventListener('change', update);
    return () => mediaQuery.removeEventListener('change', update);
  }, []);
  const tabItems = [
    {
      key: 'ai-config',
      label: (
        <span className={styles.tabLabel}>
          <ApiOutlined /> {t('settings.tabs.ai')}
        </span>
      ),
      children: <AIConfigTab />,
    },
    {
      key: 'system-prompt',
      label: (
        <span className={styles.tabLabel}>
          <FileTextOutlined /> {t('settings.tabs.systemPrompt')}
        </span>
      ),
      children: <SystemPromptTab />,
    },
    {
      key: 'appearance',
      label: (
        <span className={styles.tabLabel}>
          <BgColorsOutlined /> {t('settings.tabs.appearance')}
        </span>
      ),
      children: <AppearanceTab />,
    },
    {
      key: 'notification',
      label: (
        <span className={styles.tabLabel}>
          <BellOutlined /> {t('settings.tabs.notification')}
        </span>
      ),
      children: <NotificationTab />,
    },
    {
      key: 'logs',
      label: (
        <span className={styles.tabLabel}>
          <InfoCircleOutlined /> {t('settings.tabs.logs')}
        </span>
      ),
      children: <LogsTab />,
    },
  ];

  return (
    <Modal
      rootClassName={`settings-modal ${libraryStyles.sheet}`}
      title={
        <div>
          <div>{t('settings.title')}</div>
          <div className={styles.modalIntro}>{t('settings.description')}</div>
        </div>
      }
      open={visible}
      onCancel={onClose}
      footer={null}
      centered
      width={960}
      destroyOnHidden
      styles={{
        body: { paddingTop: 0, overflow: 'hidden' },
      }}
    >
      <div data-testid="settings-modal-content">
        <Tabs
          items={tabItems}
          defaultActiveKey="ai-config"
          tabPlacement={isCompact ? 'top' : 'start'}
          tabBarGutter={4}
          className={styles.settingsTabs}
        />
      </div>
    </Modal>
  );
}
