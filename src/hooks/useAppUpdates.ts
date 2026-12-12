import { useEffect, useRef, useState } from 'react';
import { isTauri } from '@tauri-apps/api/core';
import type { Update } from '@tauri-apps/plugin-updater';
import { tauriStore } from '../store/tauriStore';
import { updateCommands } from '../services/updateCommands';
import { createModuleLogger } from '../utils/logger';

const log = createModuleLogger('updates');
const interval = 12 * 60 * 60 * 1000;
type Phase = 'idle' | 'checking' | 'latest' | 'available' | 'downloading' | 'ready' | 'installing';
type Guard = (install: () => Promise<void>) => Promise<boolean>;

function release(update?: Update | null) {
  void update?.close().catch((error) => log.warn('Update cleanup failed', error));
}

export function useAppUpdates(guard: Guard) {
  const [visible, show] = useState(false);
  const [automatic, setAutomatic] = useState(true);
  const [phase, setPhase] = useState<Phase>('idle');
  const [error, setError] = useState('');
  const [percent, setPercent] = useState<number>();
  const [manual, setManual] = useState(false);
  const current = useRef<Update | null>(null);
  const downloaded = useRef(false);
  const active = useRef(false);
  const pending = useRef(false);
  const enabled = useRef(true);

  async function check(background: boolean) {
    if (pending.current || downloaded.current) return;
    pending.current = true;
    setError('');
    setPhase('checking');
    try {
      const { update, manual } = await updateCommands.check();
      if (!active.current || (background && !enabled.current)) {
        release(update);
        setPhase('idle');
        return;
      }
      const skipped =
        background && update && (await tauriStore.get('skippedUpdate')) === update.version;
      release(current.current);
      current.current = null;
      if (!active.current || skipped || (background && !enabled.current)) {
        release(update);
        setPhase('idle');
      } else {
        current.current = update;
        setManual(manual);
        setPhase(update ? 'available' : 'latest');
      }
      await tauriStore
        .set('lastUpdateCheck', Date.now())
        .catch((e) => log.warn('Check time not saved', e));
    } catch {
      setPhase(current.current ? 'available' : 'idle');
      if (!background) setError('updates.checkFailed');
    } finally {
      pending.current = false;
    }
  }

  useEffect(() => {
    active.current = true;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = async () => {
      const last = (await tauriStore.get('lastUpdateCheck')) ?? 0;
      if (stopped) return;
      const elapsed = Date.now() - last;
      const due = elapsed >= interval || elapsed < 0;
      if (enabled.current && due) await check(true);
      if (!stopped) timer = setTimeout(schedule, due ? interval : interval - elapsed);
    };
    if (isTauri()) {
      void tauriStore.get('autoCheckUpdates').then((value) => {
        if (stopped) return;
        enabled.current = value !== false;
        setAutomatic(enabled.current);
        timer = setTimeout(schedule, 30000);
      });
    }
    return () => {
      stopped = true;
      active.current = false;
      clearTimeout(timer);
      release(current.current);
      current.current = null;
    };
  }, []);

  async function toggle(value: boolean) {
    enabled.current = value;
    setAutomatic(value);
    try {
      await tauriStore.set('autoCheckUpdates', value);
    } catch {
      enabled.current = !value;
      setAutomatic(!value);
      setError('updates.preferenceFailed');
    }
  }

  async function skip() {
    if (!current.current || pending.current) return;
    pending.current = true;
    try {
      await tauriStore.set('skippedUpdate', current.current.version);
      downloaded.current = false;
      release(current.current);
      current.current = null;
      setPhase('idle');
      show(false);
    } catch {
      setError('updates.preferenceFailed');
    } finally {
      pending.current = false;
    }
  }

  async function proceed() {
    const update = current.current;
    if (!update) return check(false);
    if (pending.current) return;
    pending.current = true;
    setError('');
    try {
      if (manual) {
        await updateCommands.releasePage();
      } else if (phase === 'ready') {
        setPhase('installing');
        const started = await guard(async () => {
          await update.install();
          // On Windows install exits the process and the installer relaunches the app.
          await updateCommands.restart();
        });
        if (!started) setPhase('ready');
      } else {
        setPhase('downloading');
        setPercent(undefined);
        let total = 0;
        let received = 0;
        await update.download(
          (event) => {
            if (event.event === 'Started') total = event.data.contentLength ?? 0;
            if (event.event === 'Progress' && total) {
              received += event.data.chunkLength;
              setPercent(Math.min(99, Math.floor((100 * received) / total)));
            }
          },
          { timeout: 180000 }
        );
        downloaded.current = true;
        setPhase('ready');
      }
    } catch {
      setError(
        manual
          ? 'updates.openFailed'
          : phase === 'ready'
            ? 'updates.installFailed'
            : 'updates.downloadFailed'
      );
      if (!manual) {
        downloaded.current = false;
        release(update);
        current.current = null;
      }
      setPhase(manual ? 'available' : 'idle');
    } finally {
      pending.current = false;
    }
  }

  return {
    visible,
    automatic,
    phase,
    error,
    percent,
    manual,
    update: current.current,
    open() {
      show(true);
      if (!current.current) void check(false);
    },
    close() {
      if (phase !== 'installing') show(false);
    },
    toggle,
    skip,
    proceed,
  };
}
