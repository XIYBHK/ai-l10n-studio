import type { TermEntry } from '../../types/termLibrary';
import { alignTermMatches, findSourceTerms, findTermRange } from '../../utils/termMatcher';

function term(source: string, translation: string, overrides: Partial<TermEntry> = {}): TermEntry {
  return {
    source,
    user_translation: translation,
    ai_translation: '',
    context: null,
    language: 'zh-Hans',
    frequency: 1,
    created_at: '',
    ...overrides,
  };
}

describe('findSourceTerms', () => {
  it('matches Latin words case-insensitively without matching part of a word', () => {
    const file = term('file', '文件');
    const source = 'Profile FILE file_name file2 File.';
    const matches = findSourceTerms(source, [file], 'zh-CN');
    expect(matches.map(({ start, end }) => source.slice(start, end))).toEqual(['FILE', 'File']);
    expect(matches.every((match) => match.term === file)).toBe(true);
  });

  it('skips term names inside placeholders and markup, keeping visible text and explicit phrases', () => {
    const source = 'Player {Player} <icon id="Player"/> Goodbye, {Player}!';
    const player = term('Player', '玩家');
    const farewell = term('Goodbye, {Player}!', '再见，{Player}！');
    const matches = findSourceTerms(source, [player, farewell], 'zh-Hans');
    expect(matches.map(({ start, end }) => source.slice(start, end))).toEqual([
      'Player',
      'Goodbye, {Player}!',
    ]);
    const name = term('名字', 'Player', { language: 'en' });
    expect(alignTermMatches(findSourceTerms('名字', [name], 'en'), '{Player}')[0]?.aligned).toBe(
      false
    );
  });

  it('applies Unicode word boundaries to accented Latin terms', () => {
    const source = 'scafé caféine CAFÉ.';
    expect(findSourceTerms(source, [term('café', '咖啡馆')], 'zh-Hans')).toMatchObject([
      { start: 14, end: 18 },
    ]);
  });

  it('matches CJK substrings and Latin words next to CJK characters', () => {
    const source = '保存配置并启用API接口';
    const matches = findSourceTerms(source, [term('配置', '设定'), term('api', '接口')], 'zh-Hans');
    expect(matches.map(({ start, end }) => source.slice(start, end))).toEqual(['配置', 'API']);
  });

  it('treats Japanese sound marks as CJK at a Latin boundary', () => {
    const server = term('サーバー', '服务器');
    expect(findSourceTerms('サーバーURL', [server], 'zh-CN')).toEqual([
      { start: 0, end: 4, term: server },
    ]);
  });

  it('prefers the longest match and returns remaining occurrences in source order', () => {
    const save = term('Save', '保存');
    const changes = term('Save changes', '保存更改');
    expect(findSourceTerms('Save changes and Save', [save, changes], 'zh-CN')).toEqual([
      { start: 0, end: 12, term: changes },
      { start: 17, end: 21, term: save },
    ]);
  });

  it('does not drop a valid later overlapping CJK occurrence', () => {
    const matches = findSourceTerms(
      '中文甲甲甲',
      [term('甲甲', '甲乙'), term('中文甲', '中央')],
      'zh-CN'
    );
    expect(matches.map(({ start, end }) => [start, end])).toEqual([
      [0, 3],
      [3, 5],
    ]);
  });

  it('filters by target language, accepts language aliases and prefers a matching context', () => {
    const fallback = term('Open', '打开', { frequency: 10 });
    const context = term('Open', '开放', { context: 'project.access', language: 'zh_CN' });
    const unrelated = term('Open', '启动', { context: 'files', frequency: 99 });
    const traditional = term('Open', '開啟', { language: 'zh-TW', frequency: 100 });
    const terms = [fallback, context, unrelated, traditional];
    expect(findSourceTerms('Open', terms, 'zh-Hans', ['project.access'])[0]?.term).toBe(context);
    expect(findSourceTerms('Open', terms, 'zh-CN')[0]?.term).toBe(fallback);
    expect(findSourceTerms('Open', terms, 'zh-Hant')[0]?.term).toBe(traditional);
  });

  it('ignores blank terms and returns UTF-16 offsets suitable for slicing and text selection', () => {
    const source = '🚀 C++ and [Docs].';
    const matches = findSourceTerms(
      source,
      [term('', '空'), term('and', '  '), term('C++', 'C++'), term('[Docs]', '文档')],
      'zh-CN'
    );
    expect(matches.map(({ start, end }) => source.slice(start, end))).toEqual(['C++', '[Docs]']);
    expect(matches[0]?.start).toBe(3);
    expect(findSourceTerms('', [term('Open', '打开')], 'zh-CN')).toEqual([]);
  });
});

describe('alignment and original AI range', () => {
  it('marks terms aligned only when the standard translation is present', () => {
    const matches = findSourceTerms(
      'Open the file',
      [term('Open', '打开'), term('file', '文件')],
      'zh-CN'
    );
    expect(alignTermMatches(matches, '打开文档').map(({ aligned }) => aligned)).toEqual([
      true,
      false,
    ]);
    expect(alignTermMatches(matches, '').map(({ aligned }) => aligned)).toEqual([false, false]);
  });

  it('checks Latin-aligned terms as whole words', () => {
    const matches = findSourceTerms('文件', [term('文件', 'File', { language: 'en' })], 'en');
    expect(alignTermMatches(matches, 'A profile')[0]?.aligned).toBe(false);
    expect(alignTermMatches(matches, 'My FILE.')[0]?.aligned).toBe(true);
  });

  it('returns the first exact original range rather than a partial word', () => {
    expect(findTermRange('Profile: Old file and file.', 'FILE')).toEqual({ start: 13, end: 17 });
    expect(findTermRange('用户个人资料', ' 用户 ')).toEqual({ start: 0, end: 2 });
    expect(findTermRange('Open the profile', 'file')).toBeUndefined();
    expect(findTermRange('Open the profile', '')).toBeUndefined();
  });
});
