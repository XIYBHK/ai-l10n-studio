import { Fragment, useEffect, useRef, useState } from 'react';
import { CheckOutlined } from '@ant-design/icons';
import { App, Button, Popover } from 'antd';
import { useTranslation } from 'react-i18next';
import type { TermMatch } from '../../utils/termMatcher';
import type { TermCorrection } from './useEditorTerms';
import styles from '../EditorPane.module.css';

export interface EditorTermTextProps {
  matches: TermMatch[];
  getCorrection: (match: TermMatch) => TermCorrection | null;
  applyCorrection: (match: TermMatch) => void;
}

function TermCard({
  match,
  open,
  correction,
  onApply,
  onClose,
  onFocusOutside,
}: {
  match: TermMatch;
  open: boolean;
  correction: TermCorrection | null;
  onApply: () => void;
  onClose: () => void;
  onFocusOutside: (target: EventTarget | null) => void;
}) {
  const { t } = useTranslation();
  const { message } = App.useApp();
  const card = useRef<HTMLDivElement>(null);
  const standard = match.term.user_translation.trim();

  useEffect(() => {
    if (open) card.current?.focus({ preventScroll: true });
  }, [open]);

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(standard);
      message.success(t('editorTerms.copied'));
    } catch {
      message.error(t('errors.copyFailed'));
    }
  };

  return (
    <div
      ref={card}
      className={styles.termCard}
      role="dialog"
      aria-label={t('editorTerms.cardLabel')}
      tabIndex={-1}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (!(next instanceof Node) || !event.currentTarget.contains(next)) onFocusOutside(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Escape' && !event.nativeEvent.isComposing) {
          event.preventDefault();
          event.stopPropagation();
          onClose();
        }
      }}
    >
      <div className={styles.termCardHeader}>
        <strong>{standard}</strong>
        {match.aligned && (
          <span className={styles.termAligned}>
            <CheckOutlined aria-hidden="true" /> {t('editorTerms.aligned')}
          </span>
        )}
      </div>
      <div className={styles.termCardActions}>
        {correction && (
          <Button size="small" type="primary" onClick={onApply}>
            {t(`editorTerms.${correction.kind}`, { term: standard })}
          </Button>
        )}
        <Button size="small" onClick={() => void copy()}>
          {t('editorTerms.copy')}
        </Button>
      </div>
    </div>
  );
}

export function EditorTermText({
  text,
  matches,
  getCorrection,
  applyCorrection,
}: EditorTermTextProps & { text: string }) {
  const { t } = useTranslation();
  const [opened, setOpened] = useState<TermMatch | null>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  if (!matches.length) return text;

  return (
    <>
      {matches.map((match, index) => {
        const previousEnd = matches[index - 1]?.end ?? 0;
        const label = text.slice(match.start, match.end);
        const open = opened?.start === match.start && opened.term === match.term;
        const close = () =>
          setOpened((current) =>
            current?.start === match.start && current.term === match.term ? null : current
          );
        return (
          <Fragment key={match.start}>
            {text.slice(previousEnd, match.start)}
            <Popover
              placement="top"
              trigger="click"
              open={open}
              destroyOnHidden
              onOpenChange={(next) => (next ? setOpened(match) : close())}
              content={
                <TermCard
                  match={match}
                  open={open}
                  correction={open ? getCorrection(match) : null}
                  onApply={() => {
                    close();
                    applyCorrection(match);
                  }}
                  onClose={() => {
                    close();
                    trigger.current?.focus({ preventScroll: true });
                  }}
                  onFocusOutside={(target) => {
                    if (target !== trigger.current) close();
                  }}
                />
              }
            >
              <button
                type="button"
                className={styles.termMatch}
                data-aligned={match.aligned}
                aria-label={t('editorTerms.inspect', { source: label })}
                aria-haspopup="dialog"
                aria-expanded={open}
                onClick={(event) => {
                  trigger.current = event.currentTarget;
                }}
                onKeyDown={(event) => {
                  if (open && event.key === 'Escape' && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    close();
                  }
                }}
              >
                {label}
              </button>
            </Popover>
          </Fragment>
        );
      })}
      {text.slice(matches[matches.length - 1].end)}
    </>
  );
}
