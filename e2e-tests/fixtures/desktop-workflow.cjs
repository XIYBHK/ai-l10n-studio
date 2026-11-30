'use strict';

const poHeader = String.raw`# Desktop workflow fixture
msgid ""
msgstr ""
"Language: zh-CN\n"
"Plural-Forms: nplurals=1; plural=0;\n"
"Project-Id-Version: Desktop workflow\n"`;

const poPlural = String.raw`# Translators: Keep the placeholder and line break.
#. Counter label
#: src/counter.ts:12
msgctxt "counter"
msgid "{count} file\nready"
msgid_plural "{count} files\nready"
msgstr[0] "{count} 个文件\n已就绪"`;

const poExportHeader =
  '# Desktop workflow fixture\nmsgid ""\n' +
  String.raw`msgstr "Language: zh-CN\nPlural-Forms: nplurals=1; plural=0;\nProject-Id-Version: Desktop workflow\n"`;

const po =
  [
    poHeader,
    [
      '#. Toolbar action',
      '#: src/toolbar.ts:8',
      'msgctxt "qa"',
      'msgid "Use <strong>Save</strong> after editing."',
      'msgstr ""',
    ].join('\n'),
    'msgctxt "vault"\nmsgid "Open vault"\nmsgstr ""',
    'msgctxt "polish"\nmsgid "Keep workspace tidy."\nmsgstr ""',
    'msgctxt "jump"\nmsgid "Find the release notes."\nmsgstr ""',
    poPlural,
  ].join('\n\n') + '\n';

const json = {
  version: 7,
  nav: { export: 'Start export', untouched: 'Keep this label', enabled: true },
  extras: [8, 'array label', { level: null }],
  fallback: null,
};

const csvHeader = 'key,source,target,speaker,scene,notes';
const csvIntro = ['intro', '"Say, ""hello""\nthen wait"', '', 'Ada', '01', '"Director\r\nnote"'];
const csvSecond = ['second', 'Close this window', '', 'NPC', '02', 'keep'];
const csv = '\uFEFF' + [csvHeader, csvIntro.join(','), csvSecond.join(','), ''].join('\r\n');

const visualVaultSource = 'In Security, choose Open vault <strong>now</strong>.';
const batchTranslations = new Map([
  ['Use <strong>Save</strong> after editing.', '编辑后请保存。'],
  ['Open vault', '打开保险箱'],
  [visualVaultSource, '打开保险箱'],
  ['Keep workspace tidy.', '整理工作区。'],
  ['Find the release notes.', '查找发布说明。'],
  ['Start export', '开始导出'],
  ['Say, "hello"\nthen wait', '说 "你好",\n然后等待。'],
  ['Close this window', '关闭此窗口'],
]);

const csvExpected =
  '\uFEFF' +
  [
    csvHeader,
    csvIntro.with(2, '"说 ""你好"",\n然后等待。"').join(','),
    csvSecond.with(2, '关闭此窗口').join(','),
    '',
  ].join('\r\n');

module.exports = {
  po,
  poExportHeader,
  poPlural,
  json,
  csv,
  csvExpected,
  batchTranslations,
  visualVaultSource,
};
