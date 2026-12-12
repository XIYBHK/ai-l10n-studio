import {
  checkPluralTranslationQa,
  checkTranslationQa,
  countEntryQaIssues,
} from '../../utils/qaChecker';
import type { POEntry } from '../../types/tauri';
import structureExamples from '../fixtures/translationStructure.json';

it('reuses QA across 5,000 entries and only rechecks a changed entry', () => {
  let checks = 0;
  const entries: POEntry[] = Array.from({ length: 5_000 }, (_, index) => ({
    comments: [],
    translator_comments: '',
    msgctxt: '',
    occurrences: [],
    get msgid() {
      checks++;
      return 'Open item ' + index + ' {name}';
    },
    msgstr: index % 10 === 0 ? '打开条目' : '打开条目 {name}',
    msgid_plural: null,
    msgstr_plural: [],
    flags: [],
    obsolete: false,
    previous_msgid: null,
    previous_msgid_plural: null,
    previous_msgctxt: null,
    line_start: index + 1,
  }));
  function filter() {
    const start = performance.now();
    const matched = entries.filter((entry) => countEntryQaIssues(entry) > 0).length;
    return { matched, ms: performance.now() - start };
  }
  const cold = filter();
  expect(cold.matched).toBe(500);
  expect(checks).toBe(5_000);

  checks = 0;
  const cached = filter();
  expect(cached.matched).toBe(500);
  expect(checks).toBe(0);

  entries[0] = {
    ...entries[0],
    msgstr: '打开条目 {name}',
    get msgid() {
      checks++;
      return 'Open item 0 {name}';
    },
  };
  checks = 0;
  const oneChange = filter();
  expect(oneChange.matched).toBe(499);
  expect(checks).toBe(1);
  expect(countEntryQaIssues(entries[0], ['草稿缺少参数'])).toBe(1);
  expect(countEntryQaIssues(entries[0], ['草稿缺少参数'])).toBe(1);
  expect(countEntryQaIssues(entries[0])).toBe(0);
  expect(checks).toBe(2);
  console.info('QA filter (5,000 entries, ms)', {
    cold: cold.ms.toFixed(2),
    cached: cached.ms.toFixed(2),
    oneChange: oneChange.ms.toFixed(2),
  });
});

describe('checkTranslationQa', () => {
  it.each([
    ['Save changes?', '保存更改？'],
    ['%1$s has %2$d files for {name} ({{id}})', '给 {{id}} 的 {name}：%2$d 个文件，来自 %1$s'],
    ['{0} %s %04d %.2f %(name)s %2$*3$d', '已处理 {0} %s %04d %.2f %(name)s %2$*3$d'],
    ['50%off, 100% complete, write %%s', '五折，全部完成，写出 %%s'],
    ['Use {{{malformed}}} and {plain text}', '使用普通花括号'],
    ['<b>Hello</b><br>', '<b>你好</b><br>'],
    ['<a title="x > y"><ns:item id="x"/>Open</a>', '<a title="x > y"><ns:item id="x"/>打开</a>'],
    ['<!-- <b> --> <![CDATA[<a>]]> 2 < 3', '<!-- <b> --> <![CDATA[<a>]]> 二小于三'],
    ['Visit <https://example.test>', '访问 https://example.test'],
    ['\r\nHello\r\nWorld\r\n', '\n你好\n世界\n'],
  ])('accepts equivalent formatting in %j', (source, target) => {
    expect(checkTranslationQa(source, target)).toEqual([]);
  });

  it.each(structureExamples)('matches memory validation for %j', (source, target, type) => {
    expect(checkTranslationQa(source, target)[0]?.type ?? 'ok').toBe(type);
  });

  it('skips untranslated text even if the source has several formatting rules', () => {
    expect(checkTranslationQa('\n<b>%s</b>\n', '')).toEqual([]);
  });

  it('reports placeholder counts by token', () => {
    expect(checkTranslationQa('%s %s %s {name} {{id}}', '%s {name} {0} {0} {{other}}')).toEqual([
      {
        type: 'placeholder',
        severity: 'error',
        message: 'qa.placeholder',
        detail: {
          missing: [
            { token: '%s', count: 2 },
            { token: '{{id}}', count: 1 },
          ],
          extra: [
            { token: '{0}', count: 2 },
            { token: '{{other}}', count: 1 },
          ],
        },
      },
    ]);
  });

  it('reports reordered unnumbered printf arguments', () => {
    expect(checkTranslationQa('ID %d, name %s', '姓名 %s，编号 %d')[0]?.detail).toEqual({
      missing: [],
      extra: [],
      outOfOrder: { source: '%d', target: '%s' },
    });
  });

  it('accepts explicit printf reordering only when each argument keeps its use', () => {
    expect(checkTranslationQa('%s %d', '%2$d %1$s')).toEqual([]);
    expect(checkTranslationQa('%*.*f %s', '%4$s %3$*1$.*2$f')).toEqual([]);
    for (const target of ['%1$d %2$s', '%2$d %s', '%0$s %2$d']) {
      expect(checkTranslationQa('%s %d', target)[0]?.type).toBe('placeholder');
    }
    expect(checkTranslationQa('%*.*f', '%3$*2$.*1$f')[0]?.type).toBe('placeholder');
    expect(checkTranslationQa('Temperature: % 8.2f', '温度')[0]?.type).toBe('placeholder');
    expect(checkTranslationQa('%.f', '整数')[0]?.type).toBe('placeholder');
  });

  it.each([
    ['%1$s', '%2$s'],
    ['%s', '%d'],
    ['{0}', '{1}'],
    ['{{name}}', '{name}'],
  ])('reports replacement of %s with %s', (source, target) => {
    expect(checkTranslationQa(source, target)[0]?.detail).toEqual({
      missing: [{ token: source, count: 1 }],
      extra: [{ token: target, count: 1 }],
    });
  });

  it('detects missing closing tags, renamed opening tags and extra self-closing tags', () => {
    expect(checkTranslationQa('<b><a>Open</a></b><br/>', '<i><a>打开</i><br/><br/>')).toEqual([
      {
        type: 'html_tag',
        severity: 'error',
        message: 'qa.htmlTag',
        detail: {
          missing: [
            { token: '<b>', count: 1 },
            { token: '</a>', count: 1 },
            { token: '</b>', count: 1 },
          ],
          extra: [
            { token: '<i>', count: 1 },
            { token: '</i>', count: 1 },
            { token: '<br/>', count: 1 },
          ],
        },
      },
    ]);
  });

  it('distinguishes the opening, closing and self-closing forms of an XML tag', () => {
    expect(checkTranslationQa('<ns:x/>Open', '<ns:x>打开</ns:x>')[0]?.detail).toEqual({
      missing: [{ token: '<ns:x/>', count: 1 }],
      extra: [
        { token: '<ns:x>', count: 1 },
        { token: '</ns:x>', count: 1 },
      ],
    });
  });

  it('recognizes XML names starting with underscores and non-Latin letters', () => {
    expect(checkTranslationQa('<_slot/><链接>Open</链接>', '打开')[0]?.detail).toEqual({
      missing: [
        { token: '<_slot/>', count: 1 },
        { token: '<链接>', count: 1 },
        { token: '</链接>', count: 1 },
      ],
      extra: [],
    });
  });

  it('flags crossed closing tags even when the tag counts match', () => {
    expect(checkTranslationQa('<b><i>Open</i></b>', '<b><i>打开</b></i>')).toEqual([
      {
        type: 'html_tag',
        severity: 'error',
        message: 'qa.htmlTag',
        detail: { missing: [], extra: [], unpaired: '</b>' },
      },
    ]);
  });

  it('warns about leading and trailing differences even when total counts match', () => {
    expect(checkTranslationQa('\n\nOpen\n', '\n打开\n\n')).toEqual([
      {
        type: 'newline',
        severity: 'warning',
        message: 'qa.newline',
        detail: [
          { part: 'leading', source: 2, target: 1 },
          { part: 'trailing', source: 1, target: 2 },
        ],
      },
    ]);
  });

  it('warns when interior line breaks are removed', () => {
    expect(checkTranslationQa('Open\nCancel', '打开或取消')[0]?.detail).toEqual([
      { part: 'total', source: 1, target: 0 },
    ]);
  });

  it('reports all three rules independently', () => {
    expect(checkTranslationQa('<b>{name} Open</b>\n', '打开').map(({ type }) => type)).toEqual([
      'placeholder',
      'html_tag',
      'newline',
    ]);
  });
});

describe('checkPluralTranslationQa', () => {
  it('accepts either source form when their formatting differs', () => {
    expect(checkPluralTranslationQa('One file', '{count} files', '一个文件')).toEqual([]);
    expect(checkPluralTranslationQa('One file', '{count} files', '{count} 个文件')).toEqual([]);
  });

  it('keeps the applicable warning rather than reporting an error for the other source form', () => {
    expect(
      checkPluralTranslationQa('One file\n', '{count} files', '一个文件').map(
        ({ severity }) => severity
      )
    ).toEqual(['warning']);
  });
});
