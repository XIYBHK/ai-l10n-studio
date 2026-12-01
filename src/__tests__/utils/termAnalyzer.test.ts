import { analyzeTranslationDifference, calculateSimilarity } from '../../utils/termAnalyzer';

function referenceSimilarity(left: string, right: string): number {
  const length = Math.max(left.length, right.length);
  if (!length) return 1;
  const matrix = Array.from({ length: left.length + 1 }, (_, row) =>
    Array.from({ length: right.length + 1 }, (_, column) => row + column)
  );
  for (let row = 1; row <= left.length; row++) {
    for (let column = 1; column <= right.length; column++) {
      matrix[row][column] = Math.min(
        matrix[row - 1][column] + 1,
        matrix[row][column - 1] + 1,
        matrix[row - 1][column - 1] + Number(left[row - 1] !== right[column - 1])
      );
    }
  }
  return (length - matrix[left.length][right.length]) / length;
}

describe('term similarity', () => {
  it.each([
    ['empty strings', '', ''],
    ['one empty string', '', 'word'],
    ['equal strings', 'same text', 'same text'],
    ['changed prefix', 'undo action', 'redo action'],
    ['changed suffix', 'menu opened', 'menu opening'],
    ['insertion between shared ends', 'item value', 'item new value'],
    ['single substitution', '加载中', '加载完'],
    ['multiple edits', 'kitten', 'sitting'],
    ['UTF-16 code units', '\u{1f600}x', '\u{1f601}x'],
    ['combining characters', 'café', 'cafe\u0301'],
    ['long differing region', 'ab'.repeat(120), 'bc'.repeat(100)],
  ])('agrees with full Levenshtein distance for %s', (_name, left, right) => {
    const expected = referenceSimilarity(left, right);
    expect(calculateSimilarity(left, right)).toBe(expected);
    expect(calculateSimilarity(right, left)).toBe(expected);
  });

  it('matches the matrix across short inputs, including isolated surrogate halves', () => {
    const alphabet = ['a', 'b', '\ud83d', '\ude00'];
    const words = ['', ...alphabet, ...alphabet.flatMap((a) => alphabet.map((b) => a + b))];
    for (const left of words) {
      for (const right of words) {
        expect(calculateSimilarity(left, right)).toBe(referenceSimilarity(left, right));
      }
    }
  });

  it('uses the original length when one code unit changes in a 3,000-unit translation', () => {
    const left = 'a'.repeat(1500) + 'b'.repeat(1500);
    const right = left.slice(0, 1500) + 'z' + left.slice(1501);
    expect(calculateSimilarity(left, right)).toBe(2999 / 3000);
    expect(analyzeTranslationDifference('source', left, right).type).toBe('term_replacement');
  });
});
