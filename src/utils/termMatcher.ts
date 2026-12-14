import type { TermEntry } from '../types/termLibrary';
import { protectedTextRanges } from './qaChecker';
import { canonicalTargetLanguage } from './translationMemory';

export interface TermRange {
  start: number;
  end: number;
}

interface SourceTermMatch extends TermRange {
  term: TermEntry;
}

export interface TermMatch extends SourceTermMatch {
  aligned: boolean;
}

const cjk =
  /[\p{Script_Extensions=Han}\p{Script_Extensions=Hiragana}\p{Script_Extensions=Katakana}\p{Script_Extensions=Hangul}\p{Script_Extensions=Bopomofo}]/u;
const word = /[\p{L}\p{M}\p{N}_]/u;

function wordAt(text: string, index: number): boolean {
  const unit = text.charCodeAt(index);
  const code = text.codePointAt(unit >= 0xdc00 && unit <= 0xdfff ? index - 1 : index);
  if (code === undefined) return false;
  const character = String.fromCodePoint(code);
  return word.test(character) && !cjk.test(character);
}

function* termRanges(
  text: string,
  term: string,
  protectedRanges = protectedTextRanges(text)
): IterableIterator<TermRange> {
  if (!text || !term) return;
  const characters = Array.from(term);
  const hasWord = characters.some((character) => word.test(character) && !cjk.test(character));
  const checkStart = hasWord && !cjk.test(characters[0]);
  const checkEnd = hasWord && !cjk.test(characters[characters.length - 1]);
  const pattern = new RegExp(term.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');

  let match: RegExpExecArray | null;
  while ((match = pattern.exec(text))) {
    const start = match.index;
    const end = start + match[0].length;
    // Prefer longer phrases even when a later occurrence overlaps this occurrence.
    pattern.lastIndex = start + ((match[0].codePointAt(0) ?? 0) > 0xffff ? 2 : 1);
    if ((checkStart && wordAt(text, start - 1)) || (checkEnd && wordAt(text, end))) continue;
    if (protectedRanges.some((range) => range.start <= start && end <= range.end)) continue;
    yield { start, end };
  }
}

export function findTermRange(text: string, term: string): TermRange | undefined {
  for (const range of termRanges(text, term.trim())) return range;
  return undefined;
}

export function findSourceTerms(
  source: string,
  terms: readonly TermEntry[],
  targetLanguage: string,
  contexts: readonly string[] = []
): SourceTermMatch[] {
  const language = canonicalTargetLanguage(targetLanguage);
  if (!source || !language) return [];
  const protectedRanges = protectedTextRanges(source);
  const candidates = terms
    .flatMap((term) => {
      const text = term.source.trim();
      const rank = term.context === null ? contexts.length : contexts.indexOf(term.context);
      if (!text || !term.user_translation.trim() || rank < 0) return [];
      if (canonicalTargetLanguage(term.language) !== language) return [];
      return [{ term, text, rank }];
    })
    .sort(
      (a, b) =>
        b.text.length - a.text.length || a.rank - b.rank || b.term.frequency - a.term.frequency
    );

  const matches: SourceTermMatch[] = [];
  for (const { term, text } of candidates) {
    for (const range of termRanges(source, text, protectedRanges)) {
      const overlaps = matches.some(({ start, end }) => start < range.end && range.start < end);
      if (!overlaps) matches.push({ ...range, term });
    }
  }
  return matches.sort((a, b) => a.start - b.start);
}

export function alignTermMatches(
  matches: readonly SourceTermMatch[],
  translation: string
): TermMatch[] {
  const alignment = new Map<string, boolean>();
  const protectedRanges = protectedTextRanges(translation);
  return matches.map((match) => {
    const standard = match.term.user_translation.trim();
    let aligned = alignment.get(standard);
    if (aligned === undefined) {
      aligned = !termRanges(translation, standard, protectedRanges).next().done;
      alignment.set(standard, aligned);
    }
    return { ...match, aligned };
  });
}
