import { Button, Input, Popconfirm, Space } from 'antd';
import {
  ClearOutlined,
  ExportOutlined,
  ImportOutlined,
  PlusOutlined,
  SearchOutlined,
} from '@ant-design/icons';
import type { TFunction } from 'i18next';
import styles from './LibraryManager.module.css';

interface MemoryManagerToolbarProps {
  searchText: string;
  onSearchChange: (value: string) => void;
  onImport: () => Promise<void>;
  onExport: () => Promise<void>;
  onLoadBuiltin: () => Promise<void>;
  onClearAll: () => Promise<void>;
  t: TFunction;
}

export function MemoryManagerToolbar({
  searchText,
  onSearchChange,
  onImport,
  onExport,
  onLoadBuiltin,
  onClearAll,
  t,
}: MemoryManagerToolbarProps) {
  return (
    <>
      <div className={styles.tools}>
        <Space wrap>
          <Button icon={<ImportOutlined />} onClick={onImport}>
            {t('memoryManager.import')}
          </Button>
          <Button icon={<ExportOutlined />} onClick={onExport}>
            {t('memoryManager.export')}
          </Button>
          <Button icon={<PlusOutlined />} onClick={onLoadBuiltin}>
            {t('memoryManager.builtin')}
          </Button>
          <Popconfirm
            title={t('memoryManager.clearConfirm')}
            description={t('memoryManager.clearDescription')}
            onConfirm={onClearAll}
            okText={t('common.confirm')}
            cancelText={t('common.cancel')}
            okButtonProps={{ danger: true }}
          >
            <Button danger icon={<ClearOutlined />}>
              {t('memoryManager.clear')}
            </Button>
          </Popconfirm>
        </Space>
      </div>

      <Input
        aria-label={t('memoryManager.search')}
        placeholder={t('memoryManager.search')}
        prefix={<SearchOutlined />}
        value={searchText}
        onChange={(e) => onSearchChange(e.target.value)}
        style={{ marginBottom: 'var(--space-3)' }}
      />
    </>
  );
}
