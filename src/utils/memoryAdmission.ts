const QUESTION_WORD_START = /^(whether|how|what|when|where|why)\b/i;
const END_PUNCTUATION = /[.!?。！？]$/;

export interface MemoryCandidate {
  entryIndex: number;
  source: string;
  translation: string;
  context: string | null;
  language: string;
  entryVersion: number;
}

/** Return whether a source phrase is suitable for manual memory admission. */
export function isMemoryCandidatePhrase(source: string): boolean {
  if (!source || new TextEncoder().encode(source).length > 35) return false;
  if (/[\r\n\t]/.test(source) || /[{}%<>\[\]()]/.test(source)) return false;
  if (END_PUNCTUATION.test(source.trim()) || QUESTION_WORD_START.test(source.trim())) return false;

  const words = source.trim().split(/\s+/).filter(Boolean);
  return words.length > 0 && words.length <= 5;
}
