'use strict';

const assert = require('node:assert/strict');
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const zh = require('../../src/i18n/locales/zh-CN.json');
const { createIsolatedApp, cleanupIsolatedApp } = require('../scripts/app-fixture.cjs');
const { withDesktopWorkflow } = require('../scripts/desktop-workflow.cjs');
const { nativeWindow } = require('../scripts/native-window.cjs');

test('desktop guard accepts path aliases and rejects non-owned directories', (t) => {
  const container = createIsolatedApp(__filename, process.env.TMP || os.tmpdir());
  t.after(() => cleanupIsolatedApp(container));
  const tempRoot = path.join(container.directory, 'Windows desktop temporary fixtures');
  const fixture = createIsolatedApp(__filename, tempRoot);
  const probe = (directory, owner = fixture.token) =>
    spawnSync(
      'pwsh.exe',
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        path.join(__dirname, '../scripts/desktop-processes.ps1'),
        '-Directory',
        directory,
        '-Owner',
        owner,
        '-Action',
        'probe',
      ],
      {
        env: { ...process.env, TMP: tempRoot },
        encoding: 'utf8',
        windowsHide: true,
        timeout: 30000,
      }
    );

  const short = spawnSync(
    'pwsh.exe',
    [
      '-NoProfile',
      '-NonInteractive',
      '-Command',
      '(New-Object -ComObject Scripting.FileSystemObject).GetFolder($env:E2E_FIXTURE_PATH).ShortPath',
    ],
    {
      env: { ...process.env, E2E_FIXTURE_PATH: fixture.directory },
      encoding: 'utf8',
      windowsHide: true,
      timeout: 15000,
    }
  );
  if (short.error) throw short.error;
  assert.equal(short.status, 0, short.stderr);
  const shortPath = short.stdout.trim();
  assert.ok(shortPath);
  const aliases = [fixture.directory, fixture.directory.toUpperCase() + '\\.'];
  if (path.dirname(shortPath).toLowerCase() !== fixture.root.toLowerCase()) {
    aliases.push(shortPath);
    t.diagnostic('Exercised a distinct Windows short path for the fixture parent');
  } else {
    t.diagnostic('No 8.3 alias for the fixture parent; exercised case and dot-segment aliases');
  }
  for (const alias of aliases) {
    const result = probe(alias);
    if (result.error) throw result.error;
    assert.equal(result.status, 0, result.stderr);
    assert.deepEqual(JSON.parse(result.stdout), []);
  }

  const junction = path.join(fixture.root, 'run-junction');
  fs.symlinkSync(fixture.directory, junction, 'junction');
  for (const result of [
    probe(fixture.directory, 'wrong-owner'),
    probe(container.directory, container.token),
    probe(junction),
  ]) {
    if (result.error) throw result.error;
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /unowned desktop fixture/);
  }
});

async function pick(page, name) {
  const prompt = page.locator('.ant-modal-confirm:visible');
  await prompt.getByRole('button', { name }).click();
}

for (const scenario of ['clean', 'discard', 'save', 'devtools']) {
  test('native close: ' + scenario, { timeout: 90_000 }, async () => {
    await withDesktopWorkflow(async (ui, _stub, runtime) => {
      const { page } = ui;
      const close = (title) => nativeWindow('close', title, runtime.fixture);
      const running = () => nativeWindow('probe', undefined, runtime.fixture).running;

      if (scenario === 'devtools') {
        const child = await ui.openDevTools();
        const closed = child.waitForEvent('close');
        close('开发者工具');
        await closed;
        assert.ok(running(), 'Closing developer tools must keep the main window running');
        const reopened = await ui.openDevTools();
        const childClosed = reopened.waitForEvent('close');
        close();
        await Promise.all([runtime.waitForExit(), childClosed]);
        return;
      }
      if (scenario === 'clean') {
        const maximize = page.getByTestId('window-maximize');
        await maximize.waitFor();
        const snap = async () => {
          const point = await maximize.evaluate((button) => {
            const bounds = button.getBoundingClientRect();
            return {
              x: Math.round((bounds.x + bounds.width / 2) * devicePixelRatio),
              y: Math.round((bounds.y + bounds.height / 2) * devicePixelRatio),
            };
          });
          nativeWindow('snap', undefined, runtime.fixture, point);
        };
        await snap();
        await page.getByRole('button', { name: '还原', exact: true }).waitFor();
        await snap();
        await page.getByRole('button', { name: '最大化', exact: true }).waitFor();
        close();
        await runtime.waitForExit();
        return;
      }

      const file = await ui.drop('workflow.po');
      const original = fs.readFileSync(file, 'utf8');
      await ui.target.fill('退出检查');
      if (scenario === 'discard') await page.getByTestId('window-close').click();
      else close();
      const prompt = page.locator('.ant-modal-confirm:visible');
      await prompt.waitFor();
      if (scenario === 'discard') {
        await page.getByTestId('window-close').click();
        await page.evaluate(
          () =>
            new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
        );
        assert.equal(await prompt.count(), 1, 'Repeated close must share one prompt');
        await pick(page, /^取\s*消$/);
        await prompt.waitFor({ state: 'hidden' });
        assert.ok(running());
        await ui.expectTarget('退出检查');
        close();
        await pick(page, '放弃修改');
        await runtime.waitForExit();
        assert.equal(fs.readFileSync(file, 'utf8'), original);
        return;
      }

      fs.chmodSync(file, 0o444);
      try {
        await pick(page, /^保\s*存$/);
        await page
          .locator('.ant-message-notice:visible')
          .getByText(/保存失败/)
          .waitFor();
        assert.ok(running(), 'A failed save must keep the app open');
        assert.equal(fs.readFileSync(file, 'utf8'), original);
        await ui.expectTarget('退出检查');
        const status = page.locator('section[aria-label="翻译工作台"] header [role="status"]');
        const editorStatus = await page.getByRole('toolbar', { name: '编辑器工具栏' }).innerText();
        assert.equal((await status.innerText()).trim(), '文件尚未保存');
        assert.ok(editorStatus.includes(zh.workspace.editor.draftSynchronized));
        assert.ok(!editorStatus.includes('已保存'));
      } finally {
        fs.chmodSync(file, 0o666);
      }
      close();
      await pick(page, /^保\s*存$/);
      await runtime.waitForExit();
      assert.match(fs.readFileSync(file, 'utf8'), /msgstr "退出检查"/);
    });
  });
}
