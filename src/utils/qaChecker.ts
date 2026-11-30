import type { POEntry } from '../types/tauri';

type TokenQuantity = { token: string; count: number };
type TokenDifference = { missing: TokenQuantity[]; extra: TokenQuantity[] };
type PrintfOrderDifference = { source: string; target: string };
type NewlinePart = 'leading' | 'trailing' | 'total';
type NewlineDifference = { part: NewlinePart; source: number; target: number };

export type QaIssue =
  | {
      type: 'placeholder';
      severity: 'error';
      message: 'qa.placeholder';
      detail: TokenDifference & { outOfOrder?: PrintfOrderDifference };
    }
  | {
      type: 'html_tag';
      severity: 'error';
      message: 'qa.htmlTag';
      detail: TokenDifference & { unpaired?: string };
    }
  | {
      type: 'newline';
      severity: 'warning';
      message: 'qa.newline';
      detail: NewlineDifference[];
    };

const placeholders =
  /%%|%(?:\d+\$|\([A-Za-z0-9_]+\))?[-+#0']{0,6}(?:\d+|\*(?:\d+\$)?)?(?:\.(?:\d+|\*(?:\d+\$)?))?(?:hh|ll|[hljztL])?[diuoxXfFeEgGaAcspn]|\{\{[A-Za-z0-9_]+\}\}|\{[A-Za-z0-9_]+\}/g;
const tags =
  /<!--[\s\S]*?-->|<!\[CDATA\[[\s\S]*?\]\]>|<\/?([\p{L}_:][\p{L}\p{N}\p{M}_.:-]*)(?:\s(?:[^<>"']|"[^"]*"|'[^']*')*)?\/?>/gu;
const voidHtmlTags = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);
const newlineParts = ['leading', 'trailing', 'total'] as const;

function* placeholderTokens(text: string) {
  for (const { 0: token, index } of text.matchAll(placeholders)) {
    const before = text[index - 1] ?? '';
    const after = text[index + token.length] ?? '';
    if (token === '%%') continue;
    if (token.startsWith('{') && (before === '{' || after === '}')) continue;
    // A percentage followed immediately by a word is usually literal, e.g. 50%off.
    if (/^%[a-z]$/i.test(token) && /\d/.test(before) && /[a-z]/i.test(after)) continue;
    yield token;
  }
}

function* tagTokens(text: string) {
  for (const [token, name] of text.matchAll(tags)) {
    if (!name) continue; // Comments and CDATA are not tags to preserve by name.
    if (token.startsWith('</')) {
      yield `</${name}>`;
    } else if (token.endsWith('/>') || voidHtmlTags.has(name.toLowerCase())) {
      yield `<${name}/>`;
    } else {
      yield `<${name}>`;
    }
  }
}

function countTokens(tokens: Iterable<string>): Map<string, number> {
  const counts = new Map<string, number>();
  for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
  return counts;
}

function tokenDifference(source: Iterable<string>, target: Iterable<string>): TokenDifference {
  const expected = countTokens(source);
  const actual = countTokens(target);
  const difference = (first: Map<string, number>, second: Map<string, number>) =>
    Array.from(first).flatMap(([token, count]) => {
      const delta = count - (second.get(token) ?? 0);
      return delta > 0 ? [{ token, count: delta }] : [];
    });
  return { missing: difference(expected, actual), extra: difference(actual, expected) };
}

function unpairedTag(tokens: string[]): string | undefined {
  const open: string[] = [];
  for (const token of tokens) {
    if (token.endsWith('/>')) continue;
    if (!token.startsWith('</')) {
      open.push(token);
    } else if (open.pop()?.slice(1) !== token.slice(2)) {
      return token;
    }
  }
  return open[open.length - 1];
}

function printfOrderDifference(
  source: string[],
  target: string[]
): PrintfOrderDifference | undefined {
  const isSequential = (token: string) => /^%(?!\d+\$|\()/.test(token);
  const expected = source.filter(isSequential);
  const actual = target.filter(isSequential);
  const index = expected.findIndex((token, i) => token !== actual[i]);
  return index < 0 ? undefined : { source: expected[index], target: actual[index] };
}

function countNewlines(text: string): Record<NewlinePart, number> {
  const normalized = text.replace(/\r\n?/g, '\n');
  let leading = 0;
  let trailing = 0;
  let total = 0;
  while (normalized[leading] === '\n') leading++;
  for (const character of normalized) {
    if (character === '\n') {
      total++;
      trailing++;
    } else {
      trailing = 0;
    }
  }
  return { leading, trailing, total };
}

export function checkTranslationQa(source: string, target: string): QaIssue[] {
  if (!target || source === target) return [];
  const issues: QaIssue[] = [];

  const sourcePlaceholders = Array.from(placeholderTokens(source));
  const targetPlaceholders = Array.from(placeholderTokens(target));
  const placeholderDetail = tokenDifference(sourcePlaceholders, targetPlaceholders);
  const hasTokenDifference = placeholderDetail.missing.length || placeholderDetail.extra.length;
  const outOfOrder = hasTokenDifference
    ? undefined
    : printfOrderDifference(sourcePlaceholders, targetPlaceholders);
  if (hasTokenDifference || outOfOrder) {
    issues.push({
      type: 'placeholder',
      severity: 'error',
      message: 'qa.placeholder',
      detail: outOfOrder ? { ...placeholderDetail, outOfOrder } : placeholderDetail,
    });
  }

  const sourceTags = Array.from(tagTokens(source));
  const targetTags = Array.from(tagTokens(target));
  const tagDetail = tokenDifference(sourceTags, targetTags);
  if (tagDetail.missing.length || tagDetail.extra.length) {
    issues.push({ type: 'html_tag', severity: 'error', message: 'qa.htmlTag', detail: tagDetail });
  } else if (!unpairedTag(sourceTags)) {
    const unpaired = unpairedTag(targetTags);
    if (unpaired) {
      issues.push({
        type: 'html_tag',
        severity: 'error',
        message: 'qa.htmlTag',
        detail: { ...tagDetail, unpaired },
      });
    }
  }

  const sourceNewlines = countNewlines(source);
  const targetNewlines = countNewlines(target);
  const newlineDetail = newlineParts.flatMap((part) =>
    sourceNewlines[part] === targetNewlines[part]
      ? []
      : [{ part, source: sourceNewlines[part], target: targetNewlines[part] }]
  );
  if (newlineDetail.length) {
    issues.push({
      type: 'newline',
      severity: 'warning',
      message: 'qa.newline',
      detail: newlineDetail,
    });
  }
  return issues;
}

export function checkPluralTranslationQa(
  singular: string,
  plural: string,
  target: string
): QaIssue[] {
  const pluralIssues = checkTranslationQa(plural, target);
  if (!pluralIssues.length || singular === plural) return pluralIssues;

  // Target-language plural forms may legitimately follow either source form.
  const singularIssues = checkTranslationQa(singular, target);
  const score = (issues: QaIssue[]) =>
    issues.reduce((total, issue) => total + (issue.severity === 'error' ? 2 : 1), 0);
  return score(singularIssues) < score(pluralIssues) ? singularIssues : pluralIssues;
}

const entryQa = new WeakMap<
  POEntry,
  { saved?: number; draft?: { targets: readonly string[]; count: number } }
>();

/** Entries are replaced by the store when saved text changes. Keep only the latest draft result. */
export function countEntryQaIssues(entry: POEntry, targets?: readonly string[]): number {
  let cached = entryQa.get(entry);
  if (!cached) {
    cached = {};
    entryQa.set(entry, cached);
  }
  if (targets) {
    const saved = entry.msgid_plural ? entry.msgstr_plural : [entry.msgstr];
    if (
      targets.length === saved.length &&
      targets.every((target, index) => target === saved[index])
    ) {
      targets = undefined;
    }
  }
  const count = (translations: readonly string[]) => {
    const source = entry.msgid;
    const plural = entry.msgid_plural;
    return translations.reduce(
      (total, target) =>
        total +
        (plural
          ? checkPluralTranslationQa(source, plural, target)
          : checkTranslationQa(source, target)
        ).length,
      0
    );
  };
  if (!targets) {
    return (cached.saved ??= count(entry.msgid_plural ? entry.msgstr_plural : [entry.msgstr]));
  }
  const previous = cached.draft;
  if (
    previous?.targets.length === targets.length &&
    targets.every((target, index) => target === previous.targets[index])
  )
    return previous.count;
  const result = count(targets);
  cached.draft = { targets: [...targets], count: result };
  return result;
}
