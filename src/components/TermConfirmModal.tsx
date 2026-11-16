import { useEffect } from 'react';
import { Modal, Button, Alert, Space, Typography } from 'antd';
import { BookOutlined, CheckCircleOutlined } from '@ant-design/icons';
import { useTranslation } from 'react-i18next';
import { TermDifference } from '../types/termLibrary';
import { createModuleLogger } from '../utils/logger';

const { Text, Paragraph } = Typography;
const log = createModuleLogger('TermConfirmModal');

interface TermConfirmModalProps {
  visible: boolean;
  original: string;
  aiTranslation: string;
  userTranslation: string;
  difference: TermDifference;
  onConfirm: (addToLibrary: boolean) => void;
  onCancel: () => void;
}

export function TermConfirmModal({
  visible,
  original,
  aiTranslation,
  userTranslation,
  difference,
  onConfirm,
  onCancel,
}: TermConfirmModalProps) {
  const { t } = useTranslation();
  useEffect(() => {
    log.debug('TermConfirmModal 渲染', {
      visible,
      hasOriginal: !!original,
      hasAiTranslation: !!aiTranslation,
      hasUserTranslation: !!userTranslation,
      hasDifference: !!difference,
      differenceType: difference?.type,
      differenceConfidence: difference?.confidence,
    });
  }, [visible, original, aiTranslation, userTranslation, difference]);

  if (!difference) {
    log.error('TermConfirmModal: difference 为空');
    return null;
  }

  function getDifferenceDescription() {
    switch (difference.type) {
      case 'exact_match':
        return {
          title: t('termConfirm.exactTitle'),
          description: t('termConfirm.exactDescription'),
          color: 'info' as const,
        };
      case 'term_replacement':
        return {
          title: t('termConfirm.termTitle'),
          description: t('termConfirm.termDescription', {
            ai: difference.ai_term,
            user: difference.user_term,
          }),
          color: 'success' as const,
        };
      case 'style_refinement':
        return {
          title: t('termConfirm.styleTitle'),
          description: t('termConfirm.styleDescription'),
          color: 'warning' as const,
        };
      default:
        return {
          title: t('termConfirm.changedTitle'),
          description: t('termConfirm.changedDescription'),
          color: 'info' as const,
        };
    }
  }

  const diffInfo = getDifferenceDescription();
  const shouldRecommendAdding = difference.confidence > 0.6;

  return (
    <Modal
      title={
        <Space>
          <BookOutlined />
          <span>{diffInfo.title}</span>
        </Space>
      }
      open={visible}
      onCancel={onCancel}
      destroyOnHidden
      footer={[
        <Button key="cancel" onClick={() => onConfirm(false)}>
          {t('termConfirm.applyOnce')}
        </Button>,
        <Button
          key="add"
          type="primary"
          icon={<CheckCircleOutlined />}
          onClick={() => onConfirm(true)}
        >
          {t('termConfirm.addToLibrary')}
        </Button>,
      ]}
      width={500}
    >
      <Space orientation="vertical" style={{ width: '100%' }} size="middle">
        <Alert title={diffInfo.description} type={diffInfo.color} showIcon />

        <div>
          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('termConfirm.sourceLabel')}
          </Text>
          <Paragraph
            style={{
              marginTop: 4,
              marginBottom: 8,
              padding: '8px 12px',
              background: '#e6f4ff',
              border: '1px solid #91caff',
              borderRadius: 4,
              color: '#000',
            }}
          >
            {original}
          </Paragraph>

          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('termConfirm.aiLabel')}
          </Text>
          <Paragraph
            delete
            style={{
              marginTop: 4,
              marginBottom: 8,
              padding: '8px 12px',
              background: '#fff1f0',
              borderRadius: 4,
              color: '#cf1322',
            }}
          >
            {aiTranslation}
          </Paragraph>

          <Text type="secondary" style={{ fontSize: 12 }}>
            {t('termConfirm.userLabel')}
          </Text>
          <Paragraph
            style={{
              marginTop: 4,
              marginBottom: 8,
              padding: '8px 12px',
              background: '#f6ffed',
              borderRadius: 4,
              color: '#52c41a',
              fontWeight: 500,
            }}
          >
            {userTranslation}
          </Paragraph>
        </div>

        {difference.type === 'term_replacement' && difference.ai_term && difference.user_term && (
          <Alert
            title={t('termConfirm.comparisonTitle')}
            description={
              <div style={{ fontSize: 13 }}>
                <div>
                  {t('termConfirm.aiTermLabel')}
                  <Text code>{difference.ai_term}</Text>
                </div>
                <div>
                  {t('termConfirm.userTermLabel')}
                  <Text code type="success">
                    {difference.user_term}
                  </Text>
                </div>
              </div>
            }
            type="info"
            showIcon
          />
        )}

        {!shouldRecommendAdding && (
          <Alert
            title={t('termConfirm.lowConfidenceTitle')}
            description={t('termConfirm.lowConfidenceDescription')}
            type="warning"
            showIcon
            closable
          />
        )}

        <div style={{ fontSize: 12, color: '#8c8c8c', marginTop: 8 }}>
          {t('termConfirm.reuseHint')}
        </div>
      </Space>
    </Modal>
  );
}
