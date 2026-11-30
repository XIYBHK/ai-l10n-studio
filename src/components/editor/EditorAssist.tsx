import { useId, useRef, useState } from 'react';
import { Button } from 'antd';
import { useTranslation } from 'react-i18next';
import { useActiveAIConfig } from '../../hooks/useConfig';
import { entryAssistCommands } from '../../services/aiCommands';
import { useTargetLanguage } from '../../store';
import type { EntryAssistMode } from '../../types/generated/EntryAssistMode';
import type { EntryAssistRequest } from '../../types/generated/EntryAssistRequest';
import type { QaIssue } from '../../utils/qaChecker';
import type { TermMatch } from '../../utils/termMatcher';
import { issueDetails } from '../EditorPaneQaNotice';
import styles from '../EditorPane.module.css';

interface EditorAssistProps extends Pick<
  EntryAssistRequest,
  'source' | 'alternateSource' | 'currentTarget' | 'context' | 'comment'
> {
  matches: TermMatch[];
  qaIssues: QaIssue[];
  onAdopt: (suggestion: string) => void;
}

type AssistState = { currentTarget: string; targetLang: string; mode: EntryAssistMode } & (
  | { kind: 'pending' }
  | { kind: 'suggestion'; text: string }
  | { kind: 'error' }
);

export function EditorAssist({
  source,
  alternateSource,
  currentTarget,
  context,
  comment,
  matches,
  qaIssues,
  onAdopt,
}: EditorAssistProps) {
  const { t } = useTranslation();
  const { activeAIConfig } = useActiveAIConfig();
  const targetLang = useTargetLanguage();
  const [state, setState] = useState<AssistState | null>(null);
  const trigger = useRef<HTMLElement | null>(null);
  const hintId = useId();
  const titleId = useId();
  const modes = [
    ['generate', t('editor.assist.generate')],
    ['polish', t('editor.assist.polish')],
    ['concise', t('editor.assist.concise')],
    ['align_terms', t('editor.assist.alignTerms')],
  ] as const;

  const isCurrent = state?.currentTarget === currentTarget && state.targetLang === targetLang;
  const visible = isCurrent ? state : null;
  if (state && !isCurrent) setState(null);

  const ready = !!activeAIConfig && !!source.trim() && !!targetLang.trim();
  const busy = visible?.kind === 'pending';
  const hasDraft = !!currentTarget.trim();

  async function requestSuggestion(mode: EntryAssistMode) {
    if (!ready || busy || (mode !== 'generate' && !hasDraft)) return;
    const pending = { kind: 'pending', currentTarget, targetLang, mode } as const;
    setState(pending);
    const terms = new Map(matches.map(({ term }) => [term.source, term.user_translation.trim()]));
    const matchedTerms = Array.from(terms, ([source, preferred]) => ({ source, preferred }));
    const issueHints = qaIssues.map((issue) =>
      [t(issue.message), ...issueDetails(issue, t)].join(' · ')
    );
    try {
      const text = await entryAssistCommands.suggest({
        source,
        ...(alternateSource ? { alternateSource } : {}),
        currentTarget,
        mode,
        context,
        comment,
        targetLang,
        ...(matchedTerms.length ? { matchedTerms } : {}),
        ...(issueHints.length ? { qaIssues: issueHints } : {}),
      });
      setState((previous) =>
        previous === pending ? { ...pending, kind: 'suggestion', text } : previous
      );
    } catch {
      setState((previous) => (previous === pending ? { ...pending, kind: 'error' } : previous));
    }
  }

  return (
    <section className={styles.assist}>
      <div
        className={styles.assistActions}
        role="group"
        aria-label={t('editor.assist.actions')}
        aria-describedby={activeAIConfig ? undefined : hintId}
      >
        {modes.map(([mode, label]) => (
          <Button
            key={mode}
            size="small"
            shape="round"
            className={styles.assistPill}
            loading={busy && visible.mode === mode}
            disabled={
              !ready || (busy && visible.mode !== mode) || (mode !== 'generate' && !hasDraft)
            }
            onClick={(event) => {
              trigger.current = event.currentTarget;
              void requestSuggestion(mode);
            }}
          >
            {label}
          </Button>
        ))}
      </div>
      {!activeAIConfig && (
        <div id={hintId} className={styles.assistHint}>
          {t('editor.assist.noModel')}
        </div>
      )}
      <div role="status">
        {busy && <div className={styles.assistHint}>{t('editor.assist.loading')}</div>}
        {visible?.kind === 'error' && (
          <div className={styles.assistError}>{t('editor.assist.failed')}</div>
        )}
        {visible?.kind === 'suggestion' && (
          <span className={styles.assistAnnouncement}>{t('editor.assist.suggestion')}</span>
        )}
      </div>
      {visible?.kind === 'suggestion' && (
        <section className={styles.assistCard} aria-labelledby={titleId}>
          <strong id={titleId}>{t('editor.assist.suggestion')}</strong>
          <div className={styles.assistComparison}>
            {hasDraft && (
              <div>
                <div className={styles.assistHint}>{t('editor.assist.current')}</div>
                <p className={styles.assistText}>{currentTarget}</p>
              </div>
            )}
            <div>
              <div className={styles.assistHint}>{t('editor.assist.suggested')}</div>
              <p className={styles.assistText}>{visible.text}</p>
            </div>
          </div>
          <div className={styles.assistActions}>
            <Button
              type="primary"
              size="small"
              onClick={() => {
                setState(null);
                onAdopt(visible.text);
              }}
            >
              {t('editor.assist.adopt')}
            </Button>
            <Button
              size="small"
              type="text"
              onClick={() => {
                setState(null);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              {t('editor.assist.ignore')}
            </Button>
          </div>
        </section>
      )}
    </section>
  );
}
