/**
 * 统计状态管理（持久化）
 *
 * 管理累计统计数据，应用关闭后保留
 * 使用 TauriStore 替代 localStorage
 *
 * 累计统计的唯一数据源，所有统计读写均通过此 Store
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { TranslationStats } from '../types/tauri';
import { tauriStore } from './tauriStore';
import { createModuleLogger } from '../utils/logger';
import {
  addTranslationStats,
  createEmptyTranslationStats,
  fromStoredCumulativeStats,
  toStoredCumulativeStats,
} from './translationStats';

const log = createModuleLogger('useStatsStore');

function persistStats(stats: TranslationStats, errorMessage = '保存累计统计失败') {
  void tauriStore
    .updateCumulativeStats(toStoredCumulativeStats(stats))
    .catch((err) => log.error(errorMessage, err));
}

interface StatsState {
  // 累计统计
  cumulativeStats: TranslationStats;

  // Actions
  setCumulativeStats: (stats: TranslationStats) => void;
  updateCumulativeStats: (stats: TranslationStats) => void;
  resetCumulativeStats: () => void;
}

export const useStatsStore = create<StatsState>()(
  devtools(
    (set) => ({
      // 初始状态
      cumulativeStats: createEmptyTranslationStats(),

      // Actions
      setCumulativeStats: (stats) => {
        persistStats(stats);
        set({ cumulativeStats: stats });
        log.info('累计统计已更新', stats);
      },

      updateCumulativeStats: (stats) =>
        set(({ cumulativeStats }) => {
          const next = addTranslationStats(cumulativeStats, stats);
          persistStats(next);
          return { cumulativeStats: next };
        }),

      resetCumulativeStats: () => {
        const stats = createEmptyTranslationStats();
        persistStats(stats, '重置累计统计失败');
        set({ cumulativeStats: stats });
        log.warn('累计统计已重置');
      },
    }),
    { name: 'StatsStore' }
  )
);

// ============================================
// 原子化 Selectors
// ============================================

export const selectCumulativeStats = (state: StatsState) => state.cumulativeStats;
export const selectSetCumulativeStats = (state: StatsState) => state.setCumulativeStats;
export const selectUpdateCumulativeStats = (state: StatsState) => state.updateCumulativeStats;
export const selectResetCumulativeStats = (state: StatsState) => state.resetCumulativeStats;

// 便捷 Hooks
export const useCumulativeStats = () => useStatsStore(selectCumulativeStats);
export const useUpdateCumulativeStatsAction = () => useStatsStore(selectUpdateCumulativeStats);
export const useResetCumulativeStatsAction = () => useStatsStore(selectResetCumulativeStats);

/**
 * 从 TauriStore 加载统计数据
 */
export async function loadStats() {
  try {
    await tauriStore.init();

    const stats = await tauriStore.getCumulativeStats();

    useStatsStore.setState({ cumulativeStats: fromStoredCumulativeStats(stats) });

    log.info('统计加载成功', stats);
  } catch (error) {
    log.error('加载统计失败', error);
    throw error;
  }
}
