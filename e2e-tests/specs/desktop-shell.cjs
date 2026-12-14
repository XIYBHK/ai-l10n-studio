'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const { setTimeout: delay } = require('node:timers/promises');
const { test } = require('node:test');
const { withDesktopWorkflow } = require('../scripts/desktop-workflow.cjs');
const { setDesktopViewport, stableBounds } = require('../scripts/desktop-layout.cjs');

async function assertComponentStyles(page) {
  const styles = await page.evaluate(() =>
    [...document.querySelectorAll('style[data-css-hash]')]
      .filter((node) => node.textContent.trim())
      .map((node) => ({ nonce: node.nonce, rules: node.sheet?.cssRules.length }))
  );
  assert.ok(styles.length > 5, 'Ant Design component styles must be registered');
  assert.ok(
    styles.every(({ nonce, rules }) => nonce && rules > 0),
    'CSP must accept component styles'
  );
}

async function assertPlaceholderContrast(settings) {
  const colors = await settings
    .locator('.ant-select-placeholder')
    .first()
    .evaluate((placeholder) => ({
      text: getComputedStyle(placeholder).color,
      background: getComputedStyle(placeholder.closest('.ant-modal-container')).backgroundColor,
    }));
  const rgb = (value) => value.match(/[\d.]+/g).map(Number);
  const luma = (color) =>
    color
      .slice(0, 3)
      .map((value) => value / 255)
      .map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4))
      .reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
  const background = rgb(colors.background);
  const text = rgb(colors.text);
  const alpha = text[3] ?? 1;
  const rendered = text
    .slice(0, 3)
    .map((value, index) => value * alpha + background[index] * (1 - alpha));
  const values = [luma(background), luma(rendered)];
  const contrast = (Math.max(...values) + 0.05) / (Math.min(...values) + 0.05);
  assert.ok(contrast >= 3, 'Empty model placeholder contrast: ' + contrast);
}

async function closeDialog(page, dialog) {
  await page.locator('.ant-modal:visible .ant-modal-close').click();
  await dialog.waitFor({ state: 'hidden' });
}

async function inSettings(page, action) {
  const settings = page.getByTestId('settings-modal-content');
  if (!(await settings.isVisible())) {
    await page.getByTestId('menu-more').click();
    await page.getByTestId('menu-settings-button').click();
  }
  await settings.waitFor();
  await action(settings);
  await closeDialog(page, settings);
}

async function verifySettings(page) {
  await page
    .getByRole('navigation')
    .getByRole('button', { name: '导入文件' })
    .click({ trial: true });
  assert.equal(await page.getByTestId('settings-modal-content').count(), 0);
  await inSettings(page, async (settings) => {
    await page.getByTestId('window-close').click({ trial: true });
    assert.ok(
      await page.evaluate(() =>
        document.elementFromPoint(36, 22)?.hasAttribute('data-tauri-drag-region')
      ),
      'The title bar must remain draggable over a modal mask'
    );
    const csp = await page.evaluate(async () =>
      (await fetch(location.href)).headers.get('content-security-policy')
    );
    assert.ok(
      csp.includes("script-src 'self'") && csp.includes('nonce-'),
      'Production CSP must be enforced'
    );
    await assertComponentStyles(page);
    await assertPlaceholderContrast(settings);
    const modal = page.locator('.ant-modal:visible');
    const box = await stableBounds(modal);
    const sizing = await page.locator('.ant-modal-wrap:visible').evaluate((node) => ({
      position: getComputedStyle(node).position,
      width: innerWidth,
      height: innerHeight,
    }));
    assert.equal(sizing.position, 'fixed');
    assert.ok(
      box &&
        box.width >= 700 &&
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.width <= sizing.width &&
        box.y >= 48 &&
        box.y + box.height <= sizing.height
    );
    const tabs = await settings.getByRole('tab').all();
    assert.equal(tabs.length, 5);
    for (const tab of tabs) {
      await tab.click();
      assert.ok(await settings.isVisible());
      assert.ok((await settings.getByRole('tabpanel').innerText()).trim());
      await assertComponentStyles(page);
    }
    await tabs[2].click();
    await settings.getByRole('tabpanel').locator('.ant-select').click();
    const dropdown = page.locator('.ant-select-dropdown:visible');
    await dropdown.waitFor();
    assert.ok((await dropdown.boundingBox()).width > 100);
    await page.keyboard.press('Escape');
  });
  await inSettings(page, async (settings) => assert.ok(await settings.isVisible()));
}

async function verifyThemes(page) {
  for (let turn = 0; turn < 4; turn++) {
    await page.getByTestId('menu-more').click();
    await page.getByTestId('menu-theme-toggle').waitFor();
    const { target, frames } = await page.evaluate(() => {
      const target = document.documentElement.dataset.theme === 'dark' ? 'light' : 'dark';
      document.querySelector('[data-testid="menu-theme-toggle"]').click();
      return new Promise((resolve) => {
        const frames = [];
        const sample = () => {
          const shell = getComputedStyle(document.querySelector('[data-testid="app-shell"]'));
          frames.push({
            theme: document.documentElement.dataset.theme,
            bodyTheme: document.body.dataset.theme,
            colors: [
              shell.color,
              shell.backgroundColor,
              ...['[data-testid="menu-more"]', 'h2', '[data-testid="window-titlebar"] button'].map(
                (selector) => getComputedStyle(document.querySelector(selector)).color
              ),
            ],
          });
          if (frames.length < 20) requestAnimationFrame(sample);
          else resolve({ target, frames });
        };
        requestAnimationFrame(sample);
      });
    });
    assert.ok(frames.every(({ theme, bodyTheme }) => theme === target && bodyTheme === target));
    assert.equal(
      new Set(frames.map(({ colors }) => JSON.stringify(colors))).size,
      1,
      'Theme colors must change together without flicker'
    );
    await inSettings(page, assertPlaceholderContrast);
  }
}

async function verifyLibraries(ui) {
  const { page } = ui;
  assert.equal(await page.getByRole('button', { name: '文件操作', exact: true }).count(), 0);
  const assistant = page.locator('button[aria-controls="workspace-assistant"]');
  if ((await assistant.getAttribute('aria-expanded')) !== 'true') await assistant.click();
  for (const entry of ['open-memory-manager', 'open-term-manager']) {
    await page.getByTestId(entry).click();
    const modal = page.locator('.ant-modal:visible');
    await modal.locator('.ant-table-wrapper').waitFor();
    const bounds = await stableBounds(modal);
    assert.ok(bounds.width >= 700, 'Library dialog must be at least 700px wide: ' + bounds.width);
    await assertComponentStyles(page);
    await closeDialog(page, modal);
  }
  if ((await assistant.getAttribute('aria-expanded')) === 'true') {
    await page.getByTestId('open-term-manager').focus();
    await page.keyboard.press('Escape');
    await page
      .locator('button[aria-controls="workspace-assistant"][aria-expanded="false"]')
      .waitFor();
  }
}

async function diskContains(file, text) {
  for (let tries = 0; tries < 40; tries++) {
    if (fs.readFileSync(file, 'utf8').includes(text)) return;
    await delay(100);
  }
  assert.ok(false, 'Disk did not receive ' + text);
}

async function verifyFocusedSaves(ui, file) {
  const { page, target } = ui;
  await target.fill('取消测试');
  await page.getByRole('button', { name: '取消修改 (Esc)' }).click();
  await page.locator('.ant-message-notice:visible').first().waitFor();
  await assertComponentStyles(page);
  await ui.expectTarget('');
  await target.fill('本地检查');
  await page.getByTestId('menu-save-button').click();
  await diskContains(file, 'msgstr "本地检查"');
  await target.fill('快捷键检查');
  assert.equal(await target.evaluate((node) => node === document.activeElement), true);
  await target.press('Control+s');
  await diskContains(file, 'msgstr "快捷键检查"');
  await assertComponentStyles(page);
}

async function verifyDevTools(ui) {
  const { page } = ui;
  await inSettings(page, async (settings) => {
    await settings.getByRole('tab').nth(2).click();
    await settings.getByRole('tabpanel').locator('.ant-select').click();
    await page.locator('.ant-select-item-option[title="English"]:visible').click();
    await page.waitForFunction(
      () =>
        document.querySelector('[data-testid="menu-more"]')?.getAttribute('aria-label') ===
        'More actions'
    );
  });
  const theme = await page.locator('html[data-theme]').getAttribute('data-theme');
  const child = await ui.openDevTools();
  await child.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
  await child.getByRole('tab', { name: 'Backend Logs' }).waitFor();
  await assertComponentStyles(child);
  assert.ok(
    (await child.locator('textarea').boundingBox()).width > 650,
    'Logs must fill the window'
  );
  await child
    .getByRole('button')
    .filter({ hasText: /^Pause$/ })
    .click();
  await child.getByRole('tab').nth(1).click();
  await child.getByRole('tabpanel').getByText('(updates every 2s)', { exact: false }).waitFor();

  await page.getByTestId('menu-more').click();
  await page.getByTestId('menu-theme-toggle').click();
  const next = theme === 'dark' ? 'light' : 'dark';
  await child.locator('html[data-theme="' + next + '"]').waitFor({ state: 'attached' });
  await page.getByTestId('menu-more').click();
  await page.getByTestId('menu-devtools-button').click();
  assert.equal(page.context().pages().length, 2, 'Reopening must reuse the developer tools window');
}

test(
  'production CSP, settings, libraries, theme, shortcuts and developer window',
  { timeout: 120_000 },
  async () => {
    await withDesktopWorkflow(
      async (ui) => {
        await setDesktopViewport(ui.page);
        await verifySettings(ui.page);
        const file = await ui.drop('workflow.po');
        await ui.page.getByRole('button', { name: '配置 AI 翻译', exact: true }).click();
        const settings = ui.page.getByTestId('settings-modal-content');
        await settings.waitFor();
        await closeDialog(ui.page, settings);
        await ui.page.getByTestId('menu-delivery-check').click();
        const check = ui.page.getByRole('dialog', { name: '交付检查' });
        await check.getByText('未译：4', { exact: true }).waitFor();
        await check.getByRole('button', { name: '另存为草稿…' }).waitFor();
        await check.getByRole('button', { name: /Open vault/ }).click();
        await check.waitFor({ state: 'hidden' });
        await ui.editor.getByText('Open vault', { exact: true }).waitFor();
        const title = ui.page.getByTestId('window-titlebar');
        await title.getByText('workflow.po', { exact: true }).waitFor();
        await title.getByRole('button', { name: '全局命令' }).click();
        const palette = ui.page.getByRole('dialog', { name: '全局命令' });
        await palette.waitFor();
        await ui.page.keyboard.press('Escape');
        await palette.waitFor({ state: 'hidden' });
        await verifyThemes(ui.page);
        await verifyLibraries(ui);
        await verifyFocusedSaves(ui, file);
        await verifyDevTools(ui);
      },
      { configured: false, failureName: 'desktop-shell' }
    );
  }
);
