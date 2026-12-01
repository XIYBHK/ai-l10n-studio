import { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { App, Modal, Input, Button, Form, Checkbox } from 'antd';
import { useTranslation } from 'react-i18next';
import { PlusOutlined } from '@ant-design/icons';
import { useMemoryManagerDraft } from '../hooks/useMemoryManagerDraft';
import { useTranslationMemory } from '../hooks/useTranslationMemory';
import { useSupportedLanguages } from '../hooks/useLanguage';
import { canonicalTargetLanguage } from '../utils/translationMemory';
import { useTargetLanguage } from '../store';
import styles from './LibraryManager.module.css';
import { LanguageSelector } from './LanguageSelector';
import { MemoryEntriesTable } from './MemoryEntriesTable';
import { MemoryManagerToolbar } from './MemoryManagerToolbar';

interface MemoryManagerProps {
  visible: boolean;
  onClose: () => void;
  afterClose?: () => void;
}

export function MemoryManager({ visible, onClose, afterClose }: MemoryManagerProps) {
  const { t } = useTranslation();
  const { message, modal } = App.useApp();
  const memorySource = useTranslationMemory();
  const { languages } = useSupportedLanguages(); // 从后端动态获取语言列表
  const [searchText, setSearchText] = useState('');
  const targetLanguage = useTargetLanguage();
  const [tableHeight, setTableHeight] = useState(400);
  const [showAllLanguages, setShowAllLanguages] = useState(false);

  const {
    memories,
    dirty,
    loading,
    ready,
    newLanguage,
    setNewLanguage,
    newSource,
    setNewSource,
    newTarget,
    setNewTarget,
    handleSave,
    handleDelete,
    handleClearAll,
    handleLoadBuiltin,
    handleExport,
    handleImport,
    handleAdd,
    handleEdit,
  } = useMemoryManagerDraft({ visible, onClose, targetLanguage, source: memorySource, t, message });

  const languageConfig = useMemo(() => {
    const config: Record<string, string> = {};
    languages.forEach((lang) => {
      config[canonicalTargetLanguage(lang.code)] = lang.display_name;
    });
    return config;
  }, [languages]);

  const requestClose = () => {
    if (!dirty && !newSource && !newTarget) {
      onClose();
      return;
    }
    modal.confirm({
      title: t('libraryDraft.discardTitle'),
      content: t('libraryDraft.discardDescription'),
      okText: t('document.discard'),
      cancelText: t('common.cancel'),
      okButtonProps: { danger: true },
      onOk: onClose,
    });
  };

  useEffect(() => {
    let rafId: number | null = null;

    const updateTableHeight = () => {
      const windowHeight = window.innerHeight;
      const modalContentHeight = windowHeight - 176;
      const operationAreaHeight = 144;
      const paginationHeight = 60;
      const newTableHeight = Math.max(
        200,
        modalContentHeight - operationAreaHeight - paginationHeight
      );
      setTableHeight(newTableHeight);
    };

    const handleResize = () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
      }
      rafId = requestAnimationFrame(updateTableHeight);
    };

    if (visible) {
      updateTableHeight();
      window.addEventListener('resize', handleResize);
      return () => {
        window.removeEventListener('resize', handleResize);
        if (rafId !== null) {
          cancelAnimationFrame(rafId);
        }
      };
    }
  }, [visible]);

  const deferredSearchText = useDeferredValue(searchText);
  const filteredMemories = useMemo(() => {
    const lower = deferredSearchText.toLowerCase();
    return memories.filter(
      (entry) =>
        (showAllLanguages ||
          canonicalTargetLanguage(entry.language) === canonicalTargetLanguage(targetLanguage)) &&
        (!lower ||
          entry.source.toLowerCase().includes(lower) ||
          entry.target.toLowerCase().includes(lower))
    );
  }, [memories, deferredSearchText, showAllLanguages, targetLanguage]);

  return (
    <Modal
      className={styles.manager}
      rootClassName={styles.sheet}
      title={t('memoryManager.title')}
      open={visible}
      onCancel={requestClose}
      afterClose={afterClose}
      onOk={handleSave}
      width={960}
      centered
      okText={t('common.save')}
      cancelText={t('common.cancel')}
      confirmLoading={loading}
      okButtonProps={{ disabled: !ready }}
      destroyOnHidden
      classNames={{ body: styles.body }}
    >
      <div className={styles.controls} inert={!ready}>
        <MemoryManagerToolbar
          searchText={searchText}
          onSearchChange={setSearchText}
          onImport={handleImport}
          onExport={handleExport}
          onLoadBuiltin={handleLoadBuiltin}
          onClearAll={handleClearAll}
          t={t}
        />

        <div className={styles.languageTools}>
          <LanguageSelector value={newLanguage} onChange={(code) => setNewLanguage(code)} />
          <Checkbox
            checked={!showAllLanguages}
            onChange={(event) => setShowAllLanguages(!event.target.checked)}
          >
            {t('library.currentLanguageOnly', {
              language: languageConfig[canonicalTargetLanguage(targetLanguage)] ?? targetLanguage,
            })}
          </Checkbox>
        </div>
        <Form className={styles.newEntry} size="small" layout="vertical" component="div">
          <Form.Item label={t('memoryManager.original')} htmlFor="memory-new-source">
            <Input
              id="memory-new-source"
              aria-label={t('memoryManager.original')}
              placeholder={t('memoryManager.original')}
              value={newSource}
              onChange={(e) => setNewSource(e.target.value)}
              onPressEnter={handleAdd}
            />
          </Form.Item>
          <Form.Item label={t('memoryManager.translation')} htmlFor="memory-new-target">
            <Input
              id="memory-new-target"
              aria-label={t('memoryManager.translation')}
              placeholder={t('memoryManager.translation')}
              value={newTarget}
              onChange={(e) => setNewTarget(e.target.value)}
              onPressEnter={handleAdd}
            />
          </Form.Item>
          <Button size="small" type="primary" icon={<PlusOutlined />} onClick={handleAdd}>
            {t('memoryManager.add')}
          </Button>
        </Form>
      </div>

      <MemoryEntriesTable
        entries={filteredMemories}
        loading={loading}
        tableHeight={tableHeight}
        languageConfig={languageConfig}
        onEdit={handleEdit}
        onDelete={handleDelete}
        t={t}
      />
    </Modal>
  );
}
