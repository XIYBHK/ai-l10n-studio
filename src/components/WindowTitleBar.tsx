import { useEffect, useRef, useState, type ReactNode } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import { getCurrentWindow } from '@tauri-apps/api/window';
import { useTranslation } from 'react-i18next';
import { attachWindowSnap } from '../services/windowSnap';
import { createModuleLogger } from '../utils/logger';
import studioMark from '../../assets/icon/studio.svg';
import styles from './WindowTitleBar.module.css';

const log = createModuleLogger('WindowTitleBar');
const reportError = (error: unknown) => log.logError(error, 'Window operation failed');

function WindowControls() {
  const { t } = useTranslation();
  const [maximized, setMaximized] = useState(false);
  const maximize = useRef<HTMLButtonElement>(null);
  const appWindow = getCurrentWindow();

  useEffect(() => {
    const win = getCurrentWindow();
    let active = true;
    let generation = 0;
    const sync = () => {
      const current = ++generation;
      void win
        .isMaximized()
        .then((value) => {
          if (active && current === generation) setMaximized(value);
        })
        .catch(reportError);
    };
    sync();
    window.addEventListener('resize', sync);
    const detach = maximize.current && attachWindowSnap(maximize.current);
    return () => {
      active = false;
      window.removeEventListener('resize', sync);
      detach?.();
    };
  }, []);

  return (
    <div className={styles.controls} data-tauri-drag-region="">
      <button
        type="button"
        aria-label={t('window.minimize')}
        onClick={() => void appWindow.minimize().catch(reportError)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 6.5h10" />
        </svg>
      </button>
      <button
        type="button"
        ref={maximize}
        data-testid="window-maximize"
        aria-label={maximized ? t('window.restore') : t('window.maximize')}
        onClick={() => void appWindow.toggleMaximize().catch(reportError)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d={maximized ? 'M3.5 3.5v-2h7v7h-2 M1.5 3.5h7v7h-7z' : 'M1.5 1.5h9v9h-9z'} />
        </svg>
      </button>
      <button
        type="button"
        className={styles.close}
        data-testid="window-close"
        aria-label={t('window.close')}
        onClick={() => void appWindow.close().catch(reportError)}
      >
        <svg viewBox="0 0 12 12" aria-hidden="true">
          <path d="M1 1l10 10M11 1L1 11" />
        </svg>
      </button>
    </div>
  );
}

export function WindowTitleBar({
  filePath,
  children,
}: {
  filePath: string | null;
  children: ReactNode;
}) {
  const { t } = useTranslation();
  const fileName = filePath?.split(/[/\\]/).pop();
  const [custom, setCustom] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    let active = true;
    void getCurrentWindow()
      .isDecorated()
      .then((decorated) => {
        if (active) setCustom(!decorated);
      })
      .catch(reportError);
    return () => {
      active = false;
    };
  }, []);
  return (
    <header
      className={styles.titleBar}
      data-testid="window-titlebar"
      data-tauri-drag-region={custom ? '' : undefined}
    >
      <div className={styles.identity} data-tauri-drag-region={custom ? '' : undefined}>
        <img src={studioMark} alt="" draggable={false} />
        {fileName && (
          <span className={styles.file} dir="auto">
            {fileName}
          </span>
        )}
        <span>
          {fileName && '— '}
          {t('app.name')}
        </span>
      </div>
      {children}
      {custom && <WindowControls />}
    </header>
  );
}
