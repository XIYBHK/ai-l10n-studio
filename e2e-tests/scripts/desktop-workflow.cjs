'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { performance } = require('node:perf_hooks');
const { createDesktopRuntime } = require('./desktop-runtime.cjs');
const { startStub, seedPreferences } = require('./desktop-stub-llm.cjs');
const { clearFailureEvidence, recordFailureEvidence } = require('./desktop-layout.cjs');
const { po, json, csv } = require('../fixtures/desktop-workflow.cjs');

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

  async function openSpotlight(query) {
    await page.keyboard.press('Control+k');
    const palette = page.getByRole('dialog', { name: '全局命令' });
    const search = palette.getByRole('combobox');
    await search.fill(query);
    await palette.getByRole('option', { selected: true }).filter({ hasText: query }).waitFor();
    return { palette, search };
  }

  async function spotlight(query) {
    const { palette, search } = await openSpotlight(query);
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

  async function openDevTools() {
    await page.getByTestId('menu-more').click();
    const [child] = await Promise.all([
      page.context().waitForEvent('page'),
      page.getByTestId('menu-devtools-button').click(),
    ]);
    await child.waitForURL('**/devtools.html');
    await child.locator('textarea').waitFor();
    return child;
  }

  return {
    page,
    editor,
    target,
    rows,
    batch,
    spotlight,
    openSpotlight,
    openDevTools,
    expectTarget,
    async drop(name) {
      const filePath = path.join(directory, name);
      assert.equal(path.dirname(filePath), directory);
      await page.evaluate(
        (filePath) =>
          window.__TAURI_INTERNALS__.invoke('plugin:event|emit_to', {
            target: { kind: 'AnyLabel', label: 'main' },
            event: 'tauri://drag-drop',
            payload: { paths: [filePath], position: { x: 10, y: 10 } },
          }),
        filePath
      );
      await page.getByRole('heading', { name, exact: true }).waitFor();
      return filePath;
    },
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

async function installVaultTerm(ui) {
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
  await ui.page.locator('.ant-modal-wrap:visible').waitFor({ state: 'hidden' });
}

async function withDesktopWorkflow(run, { poSource = po, configured = true, failureName } = {}) {
  const started = performance.now();
  if (failureName) clearFailureEvidence(failureName);
  const runtime = createDesktopRuntime();
  let stub;
  let page;
  try {
    stub = await startStub();
    seedPreferences(runtime.home, stub.baseUrl, { configured });
    const { directory } = runtime.fixture;
    fs.writeFileSync(path.join(directory, 'workflow.po'), poSource);
    fs.writeFileSync(path.join(directory, 'workflow.json'), JSON.stringify(json, null, 2) + '\n');
    fs.writeFileSync(path.join(directory, 'workflow.csv'), csv);
    page = await runtime.start();
    await installDialogPaths(page);
    const ui = desktop(page, directory);
    await run(ui, stub, runtime);
  } catch (error) {
    if (failureName) {
      const activePage = runtime.page?.context().pages().at(-1);
      await recordFailureEvidence(activePage ?? runtime.page, failureName);
    }
    throw error;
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
}

module.exports = { withDesktopWorkflow, installVaultTerm };
