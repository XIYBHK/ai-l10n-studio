import type { ReactNode } from 'react';
import type { TranslationStats } from '../../types/tauri';

export interface StatCardProps {
  title: string;
  value: string | number;
  suffix?: string;
  icon?: ReactNode;
  color?: string;
  size?: 'normal' | 'large';
}

export interface SessionStatsSectionProps {
  sessionStats: TranslationStats;
  language: string;
}

export interface CumulativeStatsSectionProps {
  cumulativeStats: TranslationStats;
  language: string;
  onReset: () => void;
}

export interface TermLibrarySectionProps {
  onManageClick: () => void;
  language: string;
}

export interface CostBreakdownProps {
  cost: number | null;
  language: string;
  unpricedRequests?: number;
}
