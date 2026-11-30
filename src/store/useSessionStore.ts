/**
 * 会话状态管理（瞬态）
 *
 * 职责：
 * - 管理翻译进度状态（isTranslating, progress）
 * - 管理会话统计（sessionStats）
 *
 * 注意：此 Store 的状态不持久化，应用关闭后清空
 */

import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import type { TranslationStats } from '../types/tauri';
import { addTranslationStats, createEmptyTranslationStats } from './translationStats';

interface SessionState {
  // 翻译状态
  isTranslating: boolean;
  progress: number;

  // 本次会话统计（打开文件后的所有翻译聚合）
  sessionStats: TranslationStats;

  // Actions - 翻译状态
  setTranslating: (isTranslating: boolean) => void;
  setProgress: (progress: number) => void;

  // Actions - 会话统计
  updateSessionStats: (stats: TranslationStats) => void;
  setSessionStats: (stats: TranslationStats) => void;
  resetSessionStats: () => void;
}

export const useSessionStore = create<SessionState>()(
  devtools(
    (set) => ({
      // 初始状态
      isTranslating: false,
      progress: 0,
      sessionStats: createEmptyTranslationStats(),

      // Actions - 翻译状态
      setTranslating: (isTranslating) => set({ isTranslating }),
      setProgress: (progress) => set({ progress }),

      // Actions - 会话统计管理
      updateSessionStats: (stats) =>
        set(({ sessionStats }) => ({ sessionStats: addTranslationStats(sessionStats, stats) })),

      setSessionStats: (stats) => {
        set({ sessionStats: stats });
      },

      resetSessionStats: () => {
        set({ sessionStats: createEmptyTranslationStats() });
      },
    }),
    { name: 'SessionStore' }
  )
);

// ============================================
// 原子化 Selectors
// ============================================

// 基础状态 Selectors
export const selectIsTranslating = (state: SessionState) => state.isTranslating;
export const selectProgress = (state: SessionState) => state.progress;
export const selectSessionStats = (state: SessionState) => state.sessionStats;

// Actions Selectors
export const selectSetTranslating = (state: SessionState) => state.setTranslating;
export const selectSetProgress = (state: SessionState) => state.setProgress;
export const selectUpdateSessionStats = (state: SessionState) => state.updateSessionStats;
export const selectSetSessionStats = (state: SessionState) => state.setSessionStats;
export const selectResetSessionStats = (state: SessionState) => state.resetSessionStats;

// 便捷 Hooks
export const useIsTranslating = () => useSessionStore(selectIsTranslating);
export const useProgress = () => useSessionStore(selectProgress);
export const useSessionStats = () => useSessionStore(selectSessionStats);

// Actions Hooks
export const useSetTranslating = () => useSessionStore(selectSetTranslating);
export const useSetProgress = () => useSessionStore(selectSetProgress);
export const useUpdateSessionStats = () => useSessionStore(selectUpdateSessionStats);
export const useResetSessionStats = () => useSessionStore(selectResetSessionStats);
