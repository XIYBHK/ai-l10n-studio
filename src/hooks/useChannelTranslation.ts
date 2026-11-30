import { useCallback, useEffect, useRef } from 'react';
import { Channel } from '@tauri-apps/api/core';
import { invoke } from '../services/tauriInvoke';
import { createModuleLogger } from '../utils/logger';
import type { BatchProgressEvent } from '../types/generated/BatchProgressEvent';
import type { BatchResultWithTaskId } from '../types/generated/BatchResultWithTaskId';
import type { TranslationInput } from '../types/generated/TranslationInput';
import type { TranslationItem } from '../types/generated/TranslationItem';
import type { ContextualRefineRequest, TranslationStats } from '../types/tauri';

const log = createModuleLogger('useChannelTranslation');
export type { BatchProgressEvent, BatchResultWithTaskId };
export interface TranslationCallbacks {
  updateIntervalMs?: number;
  onProgress?: (processed: number, total: number, percentage: number) => void;
  onStats?: (stats: TranslationStats) => void;
  onItems?: (items: TranslationItem[]) => void;
}

interface Run {
  taskId: number | null;
  cancelRequested: boolean;
  cancelSent: boolean;
  finished: Promise<void>;
  finish: () => void;
  discardUpdates: () => void;
}

interface ProgressSnapshot {
  processed: number;
  total: number;
  stats: TranslationStats;
}

async function cancelRun(run: Run) {
  run.cancelRequested = true;
  if (run.taskId === null || run.cancelSent) return;
  run.cancelSent = true;
  try {
    await invoke('cancel_translation', { taskId: run.taskId });
  } catch (error) {
    run.cancelSent = false;
    throw error;
  }
}

export const useChannelTranslation = () => {
  const activeRun = useRef<Run | null>(null);
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (activeRun.current) {
        activeRun.current.discardUpdates();
        void cancelRun(activeRun.current).catch((error) => log.error('Cancel failed', error));
      }
      activeRun.current = null;
    };
  }, []);

  const translateBatch = useCallback(
    async (
      inputs: TranslationInput[],
      targetLanguage: string,
      callbacks: TranslationCallbacks = {},
      refineRequests?: ContextualRefineRequest[]
    ): Promise<BatchResultWithTaskId> => {
      if (inputs.length === 0) throw new Error('No translation inputs');
      if (activeRun.current) throw new Error('A translation is already running');
      let finish = () => {};
      const finished = new Promise<void>((resolve) => {
        finish = resolve;
      });
      let timer: ReturnType<typeof setTimeout> | undefined;
      let pending: ProgressSnapshot | undefined;
      const pendingItems = new Map<number, TranslationItem>();
      const discardUpdates = () => {
        if (timer !== undefined) clearTimeout(timer);
        timer = undefined;
        pending = undefined;
        pendingItems.clear();
      };
      const run: Run = {
        taskId: null,
        cancelRequested: false,
        cancelSent: false,
        finished,
        finish,
        discardUpdates,
      };
      activeRun.current = run;
      const isCurrent = () => mounted.current && activeRun.current === run;
      let processed = 0;
      const received = new Map<number, TranslationItem>();
      const flush = () => {
        const snapshot = pending;
        const items = [...pendingItems.values()];
        discardUpdates();
        if (!snapshot || !isCurrent()) return;
        if (items.length) callbacks.onItems?.(items);
        callbacks.onStats?.(snapshot.stats);
        const { processed, total } = snapshot;
        callbacks.onProgress?.(processed, total, total ? (processed / total) * 100 : 0);
      };
      const queue = (items: TranslationItem[], snapshot: ProgressSnapshot, final = false) => {
        for (const item of items) {
          const previous = received.get(item.index);
          if (previous?.translation === item.translation && previous.source === item.source)
            continue;
          received.set(item.index, item);
          pendingItems.set(item.index, item);
        }
        pending = snapshot;
        const interval = callbacks.updateIntervalMs ?? 0;
        if (final || interval <= 0) flush();
        else if (timer === undefined) timer = setTimeout(flush, interval);
      };
      const observeTask = (taskId: number) => {
        run.taskId = taskId;
        if (run.cancelRequested) {
          void cancelRun(run).catch((error) => log.error('Cancel failed', error));
        }
      };
      try {
        const progressChannel = new Channel<BatchProgressEvent>();
        progressChannel.onmessage = (event) => {
          observeTask(event.task_id);
          if (!isCurrent()) return;
          processed = Math.max(processed, event.processed);
          queue(event.items, { processed, total: event.total, stats: event.stats });
        };
        const result = await invoke<BatchResultWithTaskId>(
          refineRequests ? 'contextual_refine' : 'translate_batch_with_channel',
          {
            ...(refineRequests ? { requests: refineRequests } : { inputs }),
            targetLanguage,
            progressChannel,
          }
        );
        observeTask(result.task_id);
        if (isCurrent()) {
          // The return value is authoritative even if a final channel event was lost.
          queue(
            result.items,
            { processed: result.items.length, total: inputs.length, stats: result.stats },
            true
          );
        }
        return result;
      } finally {
        try {
          // Failed requests can still have reported completed items and usage.
          flush();
        } finally {
          run.finish();
          if (isCurrent()) activeRun.current = null;
        }
      }
    },
    []
  );

  const cancelTranslation = useCallback(async () => {
    if (activeRun.current) await cancelRun(activeRun.current);
  }, []);

  const reset = useCallback(() => {
    if (activeRun.current) {
      activeRun.current.discardUpdates();
      void cancelRun(activeRun.current).catch((error) => log.error('Cancel failed', error));
    }
    activeRun.current = null;
  }, []);

  const cancelAndWait = useCallback(async () => {
    const run = activeRun.current;
    if (!run) return;
    await cancelRun(run);
    await run.finished;
  }, []);

  return {
    translateBatch,
    cancelTranslation,
    cancelAndWait,
    reset,
  };
};
