const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const evidence = path.resolve(
  process.env.TAURI_E2E_EVIDENCE_DIR ||
    path.join(__dirname, '../../docs/audits/2026-10-05/stats-models')
);
let failed = false;

async function capture(name) {
  await browser.performActions([
    {
      type: 'pointer',
      id: 'capture-pointer',
      parameters: { pointerType: 'mouse' },
      actions: [{ type: 'pointerMove', duration: 0, origin: 'viewport', x: 80, y: 130 }],
    },
  ]);
  await browser.releaseActions();
  await browser.waitUntil(() =>
    browser.execute(() =>
      [...document.querySelectorAll('.ant-tooltip')].every(
        (node) => !node.getClientRects().length || getComputedStyle(node).visibility === 'hidden'
      )
    )
  );
  await browser.executeAsync((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  await browser.saveScreenshot(path.join(evidence, name + '.png'));
  const state = await browser.execute(() => {
    const visible = (node) =>
      node.getClientRects().length && getComputedStyle(node).visibility !== 'hidden';
    return {
      theme: document.documentElement.dataset.theme,
      viewport: { width: innerWidth, height: innerHeight },
      assistant: document.querySelector('#workspace-assistant')?.textContent,
      metrics: [...document.querySelectorAll('section[aria-label] [class*="metricValue"]')].map(
        (node) => Number.parseInt(node.textContent, 10)
      ),
      bareKeys: [...document.querySelectorAll('h2,h3,p,button')]
        .filter(visible)
        .filter((node) => /emptyState\.|common\.loading|aiWorkspace\./.test(node.textContent))
        .map((node) => node.textContent),
      overflow: [
        ...document.querySelectorAll(
          'h2,h3,button,[class*="metric"],[class*="costHeading"],.ant-segmented-item-label'
        ),
      ]
        .filter(visible)
        .filter((node) => node.scrollWidth > node.clientWidth + 2)
        .map((node) => ({
          text: node.textContent,
          width: node.clientWidth,
          scroll: node.scrollWidth,
        })),
    };
  });
  fs.writeFileSync(path.join(evidence, name + '.json'), JSON.stringify(state, null, 2) + '\n');
  assert.deepEqual(state.bareKeys, []);
  assert.deepEqual(state.overflow, []);
}

describe('Real configured API activity and model discovery', () => {
  beforeEach(function () {
    if (failed) this.skip();
  });
  afterEach(async function () {
    if (this.currentTest.state === 'failed') {
      failed = true;
      await capture('failed-activity');
    }
  });
  before(() => {
    assert.equal(
      process.env.TAURI_E2E_USE_CONFIGURED_API,
      '1',
      'Live API test must be explicitly enabled'
    );
    fs.mkdirSync(evidence, { recursive: true });
  });

  it('enriches an existing Flash model using the real models endpoint', async () => {
    await browser.setWindowSize(1440, 960);
    await browser.$('[data-testid="menu-more"]').click();
    await browser.$('[data-testid="menu-settings-button"]').click();
    await browser.$('[data-testid="settings-modal-content"]').waitForDisplayed();
    const edit = await browser.$('.ant-card-extra button:not([aria-label])');
    await edit.waitForDisplayed();
    await edit.click();
    await browser.$('input[aria-label="模型 ID"]').waitForDisplayed();
    const key = await browser.$('#model-api-key');
    assert.equal(await key.getValue(), '', 'Saved credentials must remain write-only');
    await browser.$('button=发现模型').click();
    await browser.waitUntil(
      async () =>
        (await browser.$('input[aria-label="模型显示名称"]').getValue()) === 'DeepSeek-V4.1-Flash',
      { timeout: 45000, timeoutMsg: 'Existing Flash metadata was not enriched' }
    );
    const ids = await browser.$$('input[aria-label="模型 ID"]');
    const names = await browser.$$('input[aria-label="模型显示名称"]');
    const contexts = await browser.$$('input[aria-label="上下文窗口"]');
    const limits = await browser.$$('input[aria-label="最大输出 Token"]');
    const rows = [];
    for (let i = 0; i < ids.length; i++)
      rows.push({
        id: await ids[i].getValue(),
        name: await names[i].getValue(),
        context: Number(await contexts[i].getValue()),
        maxTokens: Number(await limits[i].getValue()),
      });
    assert.equal(rows[0].id, 'deepseek-flash');
    assert.equal(rows[0].context, 1048576);
    assert.equal(rows[0].maxTokens, 1024, 'The saved output limit must be preserved');
    assert.ok(
      rows.some(
        (row) =>
          row.id === 'deepseek-v4-pro' &&
          row.name &&
          row.context === 1048576 &&
          row.maxTokens === 393216
      )
    );
    fs.writeFileSync(
      path.join(evidence, 'discovered-models.json'),
      JSON.stringify(rows, null, 2) + '\n'
    );
    await ids[0].scrollIntoView();
    await capture('model-discovery');
    await browser.$('button=保存供应商').click();
    await browser.waitUntil(async () => !(await browser.$('#model-api-key').isExisting()));
    await browser.$('.ant-modal-close').click();
    await browser.waitUntil(() =>
      browser.execute(() => !document.querySelector('.ant-modal-wrap'))
    );
  });

  it('translates two entries, shows known cost and localized empty groups, and folds history', async () => {
    const error = await browser.executeAsync(
      (filePath, done) =>
        window.__TAURI_INTERNALS__
          .invoke('plugin:event|emit_to', {
            target: { kind: 'AnyLabel', label: 'main' },
            event: 'tauri://drag-drop',
            payload: { paths: [filePath], position: { x: 10, y: 10 } },
          })
          .then(
            () => done(null),
            (error) => done(String(error))
          ),
      process.env.TAURI_E2E_PO_PATH
    );
    assert.equal(error, null);
    await browser.$('textarea[aria-label="译文编辑"]').waitForDisplayed();
    await browser.$('button[aria-label="批量翻译"]').click();
    await browser.waitUntil(
      async () => {
        const section = await browser.$('section[aria-label="当前文件 · 处理记录"]');
        return (
          (await section.isExisting()) &&
          Number.parseInt(await section.$('[class*="metricValue"]').getText(), 10) === 2
        );
      },
      { timeout: 90000, timeoutMsg: 'Two-entry real translation did not finish' }
    );
    const current = await browser.$('section[aria-label="当前文件 · 处理记录"]');
    assert.ok((await current.getText()).includes('从打开文件起累计'));
    const metrics = await current.$$('[class*="metricValue"]');
    assert.equal(Number.parseInt(await metrics[3].getText(), 10), 0);
    const estimate = await current.$('[data-testid="cost-estimate"]');
    assert.ok(!(await estimate.getText()).includes('缺少价格'));
    assert.match(await estimate.getText(), /US\$0\.[0-9]*[1-9]/);
    await browser.$('.ant-segmented-item [aria-label="未翻译: 0"]').click();
    await browser.$('div=暂无未翻译条目').waitForDisplayed();
    for (const theme of ['dark', 'light']) {
      if ((await browser.execute(() => document.documentElement.dataset.theme)) !== theme) {
        await browser.$('[data-testid="menu-more"]').click();
        await browser.$('[data-testid="menu-theme-toggle"]').click();
      }
      await browser.waitUntil(() =>
        browser.execute((value) => document.documentElement.dataset.theme === value, theme)
      );
      await capture('activity-' + theme);
    }
    const history = await browser.$('span=历史累计');
    await history.click();
    await browser.$('p*=包含此前文件').waitForDisplayed();
    await capture('activity-history');
    await history.click();
    await browser.$('[data-testid="menu-save-button"]').click();
    await browser.waitUntil(() =>
      /msgid "Settings"\s+msgstr "[^"\r\n]+"/u.test(
        fs.readFileSync(process.env.TAURI_E2E_PO_PATH, 'utf8')
      )
    );
    const saved = fs.readFileSync(process.env.TAURI_E2E_PO_PATH, 'utf8');
    assert.ok(!saved.includes('msgstr ""\n\nmsgid "Save file"'));
    await browser.setWindowSize(1000, 700);
    await browser.$('button[aria-controls="workspace-assistant"]').click();
    await browser.$('.ant-drawer-section').waitForDisplayed();
    await capture('activity-narrow');
    await browser.keys('Escape');
  });
});
