import { TermDifference } from '../types/termLibrary';
import type { POEntry } from '../types/tauri';
import { isMemoryCandidatePhrase } from './memoryAdmission';

function wording(text: string) {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}]/gu, '');
}

/** Glossary rules store a complete phrase, not an inferred word alignment. */
export function shouldSuggestTerm(entry: POEntry, revision: string): boolean {
  if (
    !entry.needsReview ||
    entry.translationSource !== 'ai' ||
    entry.msgid_plural ||
    entry.obsolete ||
    ![entry.msgid, entry.msgstr, revision].every(isMemoryCandidatePhrase)
  )
    return false;

  const before = wording(entry.msgstr);
  const after = wording(revision);
  if (!wording(entry.msgid) || !before || !after || before === after) return false;
  return isWorthAdding(
    analyzeTranslationDifference(entry.msgid, entry.msgstr, revision),
    entry.msgid.length
  );
}

export function analyzeTranslationDifference(
  original: string,
  aiTranslation: string,
  userTranslation: string
): TermDifference {
  if (aiTranslation === userTranslation) {
    return {
      type: 'unknown',
      confidence: 0,
    };
  }

  const similarity = calculateSimilarity(aiTranslation, userTranslation);
  if (similarity < 0.3) {
    return {
      type: 'exact_match',
      confidence: 1.0,
    };
  }

  const termDiff = extractTermDifference(aiTranslation, userTranslation);
  if (termDiff) {
    return {
      type: 'term_replacement',
      source_term: original,
      ai_term: termDiff.ai,
      user_term: termDiff.user,
      confidence: 0.8,
    };
  }

  if (similarity > 0.6) {
    return {
      type: 'style_refinement',
      confidence: 0.6,
    };
  }

  return {
    type: 'unknown',
    confidence: 0.3,
  };
}

export function calculateSimilarity(str1: string, str2: string): number {
  if (str1 === str2) return 1;
  if (!str1.length || !str2.length) return 0;
  const [longer, shorter] = str1.length >= str2.length ? [str1, str2] : [str2, str1];
  const editDistance = getEditDistance(longer, shorter);
  return (longer.length - editDistance) / longer.length;
}

function getEditDistance(longer: string, shorter: string): number {
  let start = 0;
  let longEnd = longer.length;
  let shortEnd = shorter.length;
  while (start < shortEnd && longer.charCodeAt(start) === shorter.charCodeAt(start)) start++;
  while (shortEnd > start && longer.charCodeAt(longEnd - 1) === shorter.charCodeAt(shortEnd - 1)) {
    longEnd--;
    shortEnd--;
  }

  const width = shortEnd - start;
  if (width === 0) return longEnd - start;
  let previous = new Uint32Array(width + 1);
  let current = new Uint32Array(width + 1);
  for (let column = 1; column <= width; column++) previous[column] = column;
  for (let index = start; index < longEnd; index++) {
    current[0] = index - start + 1;
    const code = longer.charCodeAt(index);
    for (let column = 1; column <= width; column++) {
      current[column] =
        code === shorter.charCodeAt(start + column - 1)
          ? previous[column - 1]
          : 1 + Math.min(previous[column - 1], previous[column], current[column - 1]);
    }
    [previous, current] = [current, previous];
  }
  return previous[width];
}

function extractTermDifference(
  aiTranslation: string,
  userTranslation: string
): { ai: string; user: string } | null {
  const aiWords = tokenize(aiTranslation);
  const userWords = tokenize(userTranslation);

  if (
    Math.abs(aiWords.length - userWords.length) > 1 ||
    aiWords.length <= 1 ||
    userWords.length <= 1
  ) {
    return {
      ai: aiTranslation,
      user: userTranslation,
    };
  }

  for (let i = 0; i < Math.max(aiWords.length, userWords.length); i++) {
    if (aiWords[i] !== userWords[i]) {
      return {
        ai: aiWords[i] || '',
        user: userWords[i] || '',
      };
    }
  }

  return null;
}

function tokenize(text: string): string[] {
  return text
    .replace(/[，。！？；：""''（）【】《》]/g, ' ')
    .split(/\s+/)
    .filter((word) => word.length > 0);
}

export function isWorthAdding(difference: TermDifference, originalLength: number): boolean {
  if (originalLength > 100) {
    return false;
  }

  if (difference.type === 'exact_match' || difference.type === 'term_replacement') {
    return difference.confidence > 0.5;
  }

  return false;
}
