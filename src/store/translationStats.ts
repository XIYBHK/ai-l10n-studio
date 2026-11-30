import type { TranslationStats } from '../types/tauri';

export interface StoredCumulativeStats {
  totalTranslated: number;
  totalTokens: number;
  totalCost: number;
  unpricedRequests: number;
  sessionCount: number;
  lastUpdated: number;
  tmHits: number;
  deduplicated: number;
  aiTranslated: number;
  tmLearned: number;
  inputTokens: number;
  outputTokens: number;
}

export function createEmptyTranslationStats(): TranslationStats {
  return {
    total: 0,
    tm_hits: 0,
    deduplicated: 0,
    ai_translated: 0,
    token_stats: {
      input_tokens: 0,
      output_tokens: 0,
      total_tokens: 0,
      cost: 0,
      unpriced_requests: 0,
    },
    tm_learned: 0,
  };
}

export function addTranslationStats(
  previous: TranslationStats,
  delta: TranslationStats
): TranslationStats {
  const before = previous.token_stats;
  const added = delta.token_stats;
  return {
    total: previous.total + delta.total,
    tm_hits: previous.tm_hits + delta.tm_hits,
    deduplicated: previous.deduplicated + delta.deduplicated,
    ai_translated: previous.ai_translated + delta.ai_translated,
    token_stats: {
      input_tokens: before.input_tokens + added.input_tokens,
      output_tokens: before.output_tokens + added.output_tokens,
      total_tokens: before.total_tokens + added.total_tokens,
      cost: before.cost + added.cost,
      unpriced_requests: before.unpriced_requests + added.unpriced_requests,
    },
    tm_learned: previous.tm_learned + delta.tm_learned,
  };
}

export function toStoredCumulativeStats(
  stats: TranslationStats
): Omit<StoredCumulativeStats, 'lastUpdated'> {
  const tokens = stats.token_stats;
  return {
    totalTranslated: stats.total,
    totalTokens: tokens.total_tokens,
    totalCost: tokens.cost,
    unpricedRequests: tokens.unpriced_requests,
    sessionCount: stats.total > 0 ? 1 : 0,
    tmHits: stats.tm_hits,
    deduplicated: stats.deduplicated,
    aiTranslated: stats.ai_translated,
    tmLearned: stats.tm_learned,
    inputTokens: tokens.input_tokens,
    outputTokens: tokens.output_tokens,
  };
}

export function fromStoredCumulativeStats(stats: StoredCumulativeStats): TranslationStats {
  return {
    total: stats.totalTranslated,
    tm_hits: stats.tmHits,
    deduplicated: stats.deduplicated,
    ai_translated: stats.aiTranslated,
    token_stats: {
      input_tokens: stats.inputTokens,
      output_tokens: stats.outputTokens,
      total_tokens: stats.totalTokens,
      cost: stats.totalCost,
      unpriced_requests: stats.unpricedRequests,
    },
    tm_learned: stats.tmLearned,
  };
}
