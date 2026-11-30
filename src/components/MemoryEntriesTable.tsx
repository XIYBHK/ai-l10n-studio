import { Button, Input, Popconfirm, Table, Tag } from 'antd';
import { DeleteOutlined } from '@ant-design/icons';
import type { TFunction } from 'i18next';
import { canonicalTargetLanguage } from '../utils/translationMemory';
import styles from './LibraryManager.module.css';

export interface MemoryEntry {
  key: string;
  source: string;
  target: string;
  language: string;
  context: string | null;
}

interface MemoryEntriesTableProps {
  entries: MemoryEntry[];
  loading: boolean;
  tableHeight: number;
  languageConfig: Record<string, string>;
  onEdit: (key: string, field: 'source' | 'target', value: string) => void;
  onDelete: (key: string) => void;
  t: TFunction;
}

export function MemoryEntriesTable({
  entries,
  loading,
  tableHeight,
  languageConfig,
  onEdit,
  onDelete,
  t,
}: MemoryEntriesTableProps) {
  const columns = [
    {
      title: t('memoryManager.original'),
      dataIndex: 'source',
      key: 'source',
      width: '30%',
      render: (text: string, record: MemoryEntry) => (
        <Input
          aria-label={t('memoryManager.original')}
          value={text}
          onChange={(e) => onEdit(record.key, 'source', e.target.value)}
          size="small"
        />
      ),
    },
    {
      title: t('memoryManager.translation'),
      dataIndex: 'target',
      key: 'target',
      width: '30%',
      render: (text: string, record: MemoryEntry) => (
        <Input
          aria-label={t('memoryManager.translation')}
          value={text}
          onChange={(e) => onEdit(record.key, 'target', e.target.value)}
          size="small"
        />
      ),
    },
    {
      title: t('memoryManager.context'),
      dataIndex: 'context',
      key: 'context',
      ellipsis: true,
      width: '17%',
    },
    {
      title: t('memoryManager.language'),
      dataIndex: 'language',
      key: 'language',
      width: '13%',
      render: (language?: string) => {
        if (!language) {
          return null;
        }
        return (
          <Tag className={styles.languageTag} variant="filled">
            {languageConfig[canonicalTargetLanguage(language)] ?? language}
          </Tag>
        );
      },
    },
    {
      title: t('memoryManager.actions'),
      key: 'action',
      width: '10%',
      render: (_: unknown, record: MemoryEntry) => (
        <Popconfirm
          title={t('memoryManager.deleteConfirm')}
          onConfirm={() => onDelete(record.key)}
          okText={t('common.confirm')}
          cancelText={t('common.cancel')}
        >
          <Button type="text" className={styles.rowDelete} icon={<DeleteOutlined />} size="small">
            {t('common.delete')}
          </Button>
        </Popconfirm>
      ),
    },
  ];

  return (
    <Table
      columns={columns}
      dataSource={entries}
      loading={loading}
      size="small"
      pagination={{
        pageSize: 10,
        showSizeChanger: true,
        showTotal: (total) => t('memoryManager.total', { count: total }),
        placement: ['bottomCenter'],
      }}
      scroll={{ x: 900, y: tableHeight }}
    />
  );
}
