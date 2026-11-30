'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { test } = require('node:test');
const { performance } = require('node:perf_hooks');
const { createDesktopRuntime } = require('../scripts/desktop-runtime.cjs');
const { startStub, seedPreferences } = require('../scripts/desktop-stub-llm.cjs');
const {
  po,
  poExportHeader,
  poPlural,
  json,
  csv,
  csvExpected,
} = require('../fixtures/desktop-workflow.cjs');

async function installDialogPaths(page) {
  await page.evaluate(() => {
    const { convertFileSrc } = window.__TAURI_INTERNALS__;
    const endpoints = Object.fromEntries(
      ['open', 'save'].map((kind) => [convertFileSrc('plugin:dialog|' + kind, 'ipc'), kind])
    );
    const fetch = window.fetch.bind(window);
    const state = { next: null, received: [] };
    window.desktopTestDialogs = state;
    // Only dismiss the OS picker with a fixture path. All file, state and AI IPC remains real.
    window.fetch = (input, ...args) => {
      const kind = typeof input === 'string' && endpoints[input];
      if (!kind) return fetch(input, ...args);
      const selection = state.next;
      state.next = null;
      state.received.push({ kind, file: selection?.kind === kind ? selection.file : null });
      return Promise.resolve(
        new Response(JSON.stringify(state.received.at(-1).file), {
          headers: { 'Tauri-Response': 'ok', 'Content-Type': 'application/json' },
        })
      );
    };
  });
}

function desktop(page, directory) {
  const toolbar = page.getByRole('navigation');
  const editor = page.locator('#main-editor');
  const target = editor.locator('textarea');
  const rows = page.locator('#entry-list').getByRole('listitem');
  const batch = toolbar.getByRole('button', { name: '批量翻译', exact: true });

  async function choose(kind, name, button, options) {
    const file = path.join(directory, name);
    assert.equal(path.dirname(file), directory);
    await page.evaluate(
      ({ kind, file }) => {
        const state = window.desktopTestDialogs;
        if (state.next) throw new Error('Previous native dialog path was not consumed');
        state.next = { kind, file };
      },
      { kind, file }
    );
    await button.click(options);
    await page.waitForFunction(
      ({ kind, file }) => {
        const received = window.desktopTestDialogs.received.at(-1);
        return received?.kind === kind && received.file === file;
      },
      { kind, file }
    );
    await page.getByRole('heading', { name, exact: true }).waitFor();
    return file;
  }

  async function spotlight(query) {
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: '全局命令' });
    const search = palette.getByRole('combobox');
    await search.fill(query);
    await palette.getByRole('option', { selected: true }).filter({ hasText: query }).waitFor();
    await search.press('Enter');
    await palette.waitFor({ state: 'hidden' });
  }

  async function expectTarget(value) {
    await page.waitForFunction(
      (value) => document.querySelector('#main-editor textarea')?.value === value,
      value
    );
    assert.equal(await target.inputValue(), value);
  }

  return {
    page,
    editor,
    target,
    rows,
    batch,
    spotlight,
    expectTarget,
    select: (source) => rows.filter({ hasText: source }).click(),
    open: (name) =>
      choose('open', name, toolbar.getByRole('button', { name: '导入文件', exact: true })),
    save: (name, saveAs = false) =>
      choose(
        'save',
        name,
        page.getByTestId('menu-save-button'),
        saveAs ? { modifiers: ['Shift'] } : undefined
      ),
  };
}

async function runPo(ui, stub) {
  const sourcePath = await ui.open('workflow.po');
  await ui.batch.click();
  await ui.expectTarget('编辑后请保存。');
  await ui.page.getByRole('button', { name: '批量翻译', exact: true }).waitFor();
  assert.deepEqual(stub.requests[0], {
    kind: 'batch',
    sources: [
      'Use <strong>Save</strong> after editing.',
      'Open vault',
      'Keep workspace tidy.',
      'Find the release notes.',
    ],
  });
  await ui.select('Use <strong>Save</strong> after editing.');
  await ui.expectTarget('编辑后请保存。');
  await ui.editor
    .getByRole('list', { name: '译文质量检查' })
    .getByText('标签不一致', { exact: false })
    .waitFor();
  const qaRow = ui.rows.filter({ hasText: 'Use <strong>Save</strong> after editing.' });
  assert.equal(await qaRow.getAttribute('aria-description'), '1 个译文质量问题');
  await qaRow.locator('.anticon-exclamation-circle').waitFor();

  await ui.page.evaluate(async () => {
    const invoke = window.__TAURI_INTERNALS__.invoke;
    const library = await invoke('get_term_library');
    await invoke('add_term_to_library', {
      source: 'Open vault',
      userTranslation: '开启保险库',
      aiTranslation: '打开保险箱',
      context: 'vault',
      language: 'zh-CN',
      expectedRevision: library.revision,
    });
  });
  await ui.spotlight('打开术语库');
  const terms = ui.page.getByRole('dialog', { name: '术语库管理' });
  await terms.getByText('Open vault', { exact: true }).waitFor();
  await terms
    .getByRole('button', { name: /^关\s*闭$/ })
    .last()
    .click();
  await terms.waitFor({ state: 'hidden' });
  await ui.select('Open vault');
  await ui.expectTarget('打开保险箱');
  await ui.editor.getByRole('button', { name: '查看术语「Open vault」' }).click();
  const term = ui.page.getByRole('dialog', { name: '术语建议' });
  await term.getByRole('button', { name: '替换为「开启保险库」' }).click();
  await ui.expectTarget('开启保险库');
  await ui.editor.getByRole('button', { name: '查看术语「Open vault」' }).click();
  await term.getByText('已对齐', { exact: false }).waitFor();
  assert.equal(await term.getByRole('button').count(), 1);
  await term.getByRole('button', { name: /^复\s*制$/ }).waitFor();

  await ui.select('Keep workspace tidy.');
  await ui.expectTarget('整理工作区。');
  await ui.editor.getByRole('button', { name: '润色语气', exact: true }).click();
  const suggestion = ui.editor.getByRole('region', { name: 'AI 建议' });
  await suggestion.getByText('当前译文', { exact: true }).waitFor();
  await suggestion.getByText('建议译文', { exact: true }).waitFor();
  await suggestion.getByText('请保持工作区整洁。', { exact: true }).waitFor();
  assert.equal(await ui.target.inputValue(), '整理工作区。');
  await suggestion.getByRole('button', { name: '采纳替换' }).click();
  await ui.expectTarget('请保持工作区整洁。');
  assert.deepEqual(stub.requests[1], {
    kind: 'assist',
    instruction: 'Polish the draft for natural tone',
  });

  await ui.spotlight('Find the release notes.');
  await ui.expectTarget('查找发布说明。');
  const file = await ui.save('po-output.po', true);
  const actual = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
  const blocks = actual.trimEnd().split('\n\n');
  const entry = (context) => blocks.find((block) => block.includes('msgctxt "' + context + '"'));
  assert.equal(blocks.length, 6);
  assert.equal(blocks[0], poExportHeader);
  assert.equal(entry('counter'), poPlural);
  assert.match(entry('qa'), /#\. Toolbar action\n#: src\/toolbar.ts:8/);
  assert.match(
    entry('qa'),
    /msgid "Use <strong>Save<\/strong> after editing\."\nmsgstr "编辑后请保存。"/
  );
  assert.match(entry('vault'), /msgid "Open vault"\nmsgstr "开启保险库"/);
  assert.match(entry('polish'), /msgid "Keep workspace tidy\."\nmsgstr "请保持工作区整洁。"/);
  assert.match(entry('jump'), /msgid "Find the release notes\."\nmsgstr "查找发布说明。"/);
  assert.equal(fs.readFileSync(sourcePath, 'utf8'), po);
}

async function runJson(ui, stub) {
  const sourcePath = await ui.open('workflow.json');
  await ui.page.getByText('JSON', { exact: true }).first().waitFor();
  await ui.select('Start export');
  await ui.editor.getByText('nav.export', { exact: true }).waitFor();
  await ui.page.getByRole('button', { name: /^翻译选中条目/ }).click();
  await ui.expectTarget('开始导出');
  await ui.batch.waitFor();
  assert.deepEqual(stub.requests[2], { kind: 'batch', sources: ['Start export'] });
  const actual = JSON.parse(fs.readFileSync(await ui.save('json-output.json'), 'utf8'));
  assert.deepEqual(actual, { ...json, nav: { ...json.nav, export: '开始导出' } });
  assert.deepEqual(Object.keys(actual), Object.keys(json));
  assert.deepEqual(Object.keys(actual.nav), Object.keys(json.nav));
  assert.equal(fs.readFileSync(sourcePath, 'utf8'), JSON.stringify(json, null, 2) + '\n');
}

async function runCsv(ui, stub) {
  const sourcePath = await ui.open('workflow.csv');
  await ui.page.getByText('CSV', { exact: true }).first().waitFor();
  await ui.batch.click();
  await ui.select('Close this window');
  await ui.expectTarget('关闭此窗口');
  await ui.batch.waitFor();
  assert.deepEqual(stub.requests[3], {
    kind: 'batch',
    sources: ['Say, "hello"\nthen wait', 'Close this window'],
  });
  const actual = fs.readFileSync(await ui.save('csv-output.csv'));
  assert.deepEqual(actual.subarray(0, 3), Buffer.from([0xef, 0xbb, 0xbf]));
  assert.equal(actual.toString('utf8'), csvExpected);
  assert.equal(fs.readFileSync(sourcePath, 'utf8'), csv);
}

test('isolated Windows Tauri desktop workflows', { timeout: 180_000 }, async (suite) => {
  const started = performance.now();
  const runtime = createDesktopRuntime();
  let stub;
  let page;
  try {
    stub = await startStub();
    seedPreferences(runtime.home, stub.baseUrl);
    const { directory } = runtime.fixture;
    fs.writeFileSync(path.join(directory, 'workflow.po'), po);
    fs.writeFileSync(path.join(directory, 'workflow.json'), JSON.stringify(json, null, 2) + '\n');
    fs.writeFileSync(path.join(directory, 'workflow.csv'), csv);
    page = await runtime.start();
    await installDialogPaths(page);
    const ui = desktop(page, directory);
    for (const [name, run] of [
      ['PO translation, QA, terms, assist, Spotlight and disk export', runPo],
      ['JSON selective translation and nested disk export', runJson],
      ['CSV translation, BOM, extension columns and multiline disk export', runCsv],
    ]) {
      let scenarioError;
      await suite.test(name, async () => {
        try {
          await run(ui, stub);
        } catch (error) {
          scenarioError = error;
          throw new Error(
            error.message +
              '\n' +
              (
                await page
                  .locator('body')
                  .innerText({ timeout: 2000 })
                  .catch(() => '')
              ).slice(0, 2000),
            { cause: error }
          );
        }
      });
      if (scenarioError) return;
    }
    assert.deepEqual(stub.errors, []);
    assert.equal(stub.requests.length, 4);
  } finally {
    try {
      await runtime.close();
    } finally {
      await stub?.close();
    }
    console.log(
      'Tauri, WebView2 CDP, Stub LLM and isolated files released in ' +
        ((performance.now() - started) / 1000).toFixed(1) +
        's'
    );
  }
});
