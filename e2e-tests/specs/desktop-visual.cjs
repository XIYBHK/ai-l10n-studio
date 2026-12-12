'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { po, visualVaultSource } = require('../fixtures/desktop-workflow.cjs');
const { withDesktopWorkflow, installVaultTerm } = require('../scripts/desktop-workflow.cjs');
const {
  setDesktopViewport,
  clearFailureEvidence,
  recordFailureEvidence,
} = require('../scripts/desktop-layout.cjs');
const {
  capture,
  assertViewport,
  assertUnclipped,
  alignTops,
  stackScreens,
  startVisualRun,
} = require('../scripts/visual-baseline.cjs');

// Existing fuzzy translations can have QA issues. Invalid model replies are rejected before rendering.
const visualPo = po
  .replace('msgctxt "qa"', '#, fuzzy\nmsgctxt "qa"')
  .replace('after editing."\nmsgstr ""', 'after editing."\nmsgstr "编辑后请保存。"')
  .replace(
    'msgctxt "vault"\nmsgid "Open vault"\nmsgstr ""',
    '#, fuzzy\nmsgctxt "vault"\nmsgid "' + visualVaultSource + '"\nmsgstr "打开保险箱"'
  );

async function setTheme(page, theme) {
  const current = await page.locator('html[data-theme]').getAttribute('data-theme');
  if (current !== theme) {
    await page.getByTestId('menu-more').click();
    await page.getByTestId('menu-theme-toggle').click();
  }
  await page.locator('html[data-theme="' + theme + '"]').waitFor({ state: 'attached' });
}

async function showQaAndTerms(ui) {
  await ui.open('workflow.po');
  await ui.batch.click();
  await ui.expectTarget('编辑后请保存。');
  await ui.batch.waitFor();
  const assistant = ui.page.locator('[aria-controls="workspace-assistant"]');
  if ((await assistant.getAttribute('aria-expanded')) === 'true') await assistant.click();

  await installVaultTerm(ui);
  await ui.select(visualVaultSource);
  await ui.expectTarget('打开保险箱');
  const highlight = ui.editor.getByRole('button', { name: '查看术语「Open vault」' });
  await highlight.scrollIntoViewIfNeeded();
  await highlight.click();
  const popover = ui.page.getByRole('dialog', { name: '术语建议' });
  const correction = popover.getByRole('button', { name: '替换为「开启保险库」' });
  const qa = ui.editor.getByRole('list', { name: '译文质量检查' });
  await qa.getByText('标签不一致', { exact: false }).waitFor();
  const row = ui.rows.filter({ hasText: visualVaultSource });
  assert.equal(await row.getAttribute('aria-description'), '1 个译文质量问题');
  await assertUnclipped(popover);
  await assertViewport(
    ui.page,
    qa,
    row.locator('.anticon-exclamation-circle'),
    highlight,
    correction
  );
}

async function showAssist(ui) {
  await ui.select('Keep workspace tidy.');
  await ui.expectTarget('整理工作区。');
  await ui.editor.getByRole('button', { name: '润色语气', exact: true }).click();
  const suggestion = ui.editor.getByRole('region', { name: 'AI 建议' });
  const currentHeading = suggestion.getByText('当前译文', { exact: true });
  const suggestedHeading = suggestion.getByText('建议译文', { exact: true });
  const currentText = suggestion.getByText('整理工作区。', { exact: true });
  const suggestedText = suggestion.getByText('请保持工作区整洁。', { exact: true });
  await assertViewport(
    ui.page,
    suggestion,
    currentHeading,
    suggestedHeading,
    currentText,
    suggestedText,
    suggestion.getByRole('button', { name: '采纳替换' })
  );
  await alignTops(currentHeading, suggestedHeading, 'AI suggestion headings');
  await alignTops(currentText, suggestedText, 'AI suggestion text');
}

async function showFormat(ui, file, format, source) {
  await ui.open(file);
  await ui.select(source);
  const name = ui.page.getByRole('heading', { name: file, exact: true });
  const details = ui.page.locator('header').filter({ has: name });
  await assertViewport(ui.page, name, details.getByText(format, { exact: true }), ui.target);
  return capture(ui.page);
}

test('Windows desktop visual baselines', { timeout: 180_000 }, async (suite) => {
  await withDesktopWorkflow(
    async (ui, stub) => {
      const { page } = ui;
      const scenarios = [
        [
          '01-qa-terms-light',
          async () => {
            await showQaAndTerms(ui);
            return capture(page);
          },
        ],
        [
          '02-ai-assist-light',
          async () => {
            await showAssist(ui);
            return capture(page);
          },
        ],
        [
          '03-spotlight-dark',
          async () => {
            await ui.select('Find the release notes.');
            await setTheme(page, 'dark');
            const { palette, search } = await ui.openSpotlight('release notes');
            const result = palette.getByRole('option', { selected: true });
            await assertUnclipped(palette);
            await assertViewport(page, search, result);
            const image = await capture(page);
            await search.press('Escape');
            await palette.waitFor({ state: 'hidden' });
            return image;
          },
        ],
        [
          '04-multiformat-dark',
          async () => {
            await ui.save('visual-po-output.po', true);
            const json = await showFormat(ui, 'workflow.json', 'JSON', 'Start export');
            const csv = await showFormat(ui, 'workflow.csv', 'CSV', 'Close this window');
            return stackScreens(page, [json, csv]);
          },
        ],
      ];
      const geometryOnly = process.env.E2E_VISUAL_GEOMETRY_ONLY === '1';
      if (geometryOnly)
        console.log('Geometry-only mode: capturing all views without pixel comparison');
      const visual = startVisualRun(
        scenarios.map(([name]) => name),
        { geometryOnly }
      );
      for (const [name] of scenarios) clearFailureEvidence('visual-' + name);
      await setDesktopViewport(page);
      await setTheme(page, 'light');
      for (const [name, shot] of scenarios) {
        let captured = false;
        await suite.test(name, async () => {
          try {
            await visual.record(page, name, await shot());
            captured = true;
          } catch (error) {
            await recordFailureEvidence(page, 'visual-' + name);
            throw error;
          }
        });
        if (!captured) return;
      }
      assert.deepEqual(stub.errors, []);
      visual.finish();
    },
    { poSource: visualPo, failureName: 'visual-workflow' }
  );
});
