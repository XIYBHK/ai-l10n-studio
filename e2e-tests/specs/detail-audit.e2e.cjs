const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { Key } = require('webdriverio');

const evidence = path.resolve(
  process.env.TAURI_E2E_EVIDENCE_DIR ||
    path.join(__dirname, '../../docs/audits/2026-10-05/detail-audit')
);
const memoryPath = () =>
  path.join(
    path.dirname(process.env.TAURI_APP_PATH),
    '.config/com.potranslator.gui/data/translation_memory.json'
  );
const readMemory = () => JSON.parse(fs.readFileSync(memoryPath(), 'utf8'));
async function withReducedMotion(verify) {
  const address = browser.capabilities['ms:edgeOptions'].debuggerAddress;
  assert.match(address, /^(localhost|127\.0\.0\.1):\d+$/);
  const url = await browser.getUrl();
  const response = await fetch(`http://${address}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  const target = (await response.json()).find((page) => page.type === 'page' && page.url === url);
  assert.ok(target, 'The owned test webview must have a DevTools target');
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Media emulation timed out')), 5000);
      const finish = (error) => {
        clearTimeout(timeout);
        if (error) reject(error);
        else resolve();
      };
      socket.addEventListener('error', () => finish(new Error('DevTools connection failed')), {
        once: true,
      });
      socket.addEventListener(
        'open',
        () =>
          socket.send(
            JSON.stringify({
              id: 1,
              method: 'Emulation.setEmulatedMedia',
              params: { features: [{ name: 'prefers-reduced-motion', value: 'reduce' }] },
            })
          ),
        { once: true }
      );
      socket.addEventListener('message', (event) => {
        const message = JSON.parse(event.data);
        if (message.id === 1) finish(message.error ? new Error(message.error.message) : null);
      });
    });
    await verify();
  } finally {
    socket.close();
  }
}
async function capture(name) {
  await browser.waitUntil(() =>
    browser.execute(() =>
      document
        .getAnimations()
        .every(
          (animation) =>
            animation.playState !== 'running' ||
            animation.effect?.getTiming().iterations === Infinity
        )
    )
  );
  await browser.executeAsync((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
  await browser.saveScreenshot(path.join(evidence, name + '.png'));
}

async function translateAndReview() {
  await browser.$('button[aria-label="批量翻译"]').click();
  await browser.$('[data-testid="memory-admission-panel"]').waitForDisplayed();
  await browser.waitUntil(async () => (await browser.$$('[data-memory-entry-index]')).length === 2);
  const rows = await browser.$$('[data-memory-entry-index]');
  assert.equal(rows.length, 2, 'Only simple phrases should be offered');
  assert.ok((await rows[0].getText()).includes('开启库'));
  return rows;
}

async function waitReviewClosed() {
  await browser.$('[data-testid="memory-admission-panel"]').waitForDisplayed({ reverse: true });
}

describe('Local translation detail audit', () => {
  before(() => {
    assert.equal(process.env.TAURI_E2E_LOCAL_TRANSLATION, '1');
    fs.mkdirSync(evidence, { recursive: true });
    fs.writeFileSync(
      path.join(evidence, 'webdriver-capabilities.json'),
      JSON.stringify(browser.capabilities, null, 2)
    );
  });

  it('imports the PO and exposes the local translation workflow', async () => {
    await browser.setWindowSize(1440, 960);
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
    await browser.$('textarea').waitForDisplayed();
    const language = await browser.execute(() => document.querySelector('nav').textContent);
    assert.ok(language.includes('简体中文'));
    assert.ok(!language.includes('zh_CN'));
    assert.equal(await browser.$('button[aria-label="文件操作"]').isExisting(), false);
    const content = await browser.execute(() => document.body.textContent);
    assert.ok(content.includes('Open vault'));
    await capture('imported');
  });

  it('prevents dragging control labels into a text selection and uses brief motion feedback', async () => {
    const segmented = await browser.$('#entry-list .ant-segmented');
    const motion = await browser.execute(() => {
      window.getSelection().removeAllRanges();
      return {
        labelSelection: [...document.querySelectorAll('#entry-list .ant-segmented-item-label')].map(
          (node) => getComputedStyle(node).userSelect
        ),
        buttonSelection: getComputedStyle(document.querySelector('button[aria-label="批量翻译"]'))
          .userSelect,
        textSelection: getComputedStyle(document.querySelector('#main-editor textarea')).userSelect,
        reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
      };
    });
    assert.ok(motion.labelSelection.every((value) => value === 'none'));
    assert.equal(motion.buttonSelection, 'none');
    assert.notEqual(motion.textSelection, 'none');
    await browser
      .action('pointer')
      .move({ origin: segmented, x: -50, y: 0 })
      .down({ button: 0 })
      .move({ origin: segmented, x: 70, y: 0, duration: 300 })
      .up({ button: 0 })
      .perform();
    assert.equal(await browser.execute(() => window.getSelection().toString()), '');
    fs.writeFileSync(
      path.join(evidence, 'control-selection-motion.json'),
      JSON.stringify(motion, null, 2)
    );
    await browser.$('span[aria-label="未翻译: 3"]').click();
  });

  it('keeps work through native refresh keys and uses a fixed, internally scrolling editor', async () => {
    const editor = await browser.$('#main-editor textarea');
    await editor.setValue('Draft survives refresh');
    await browser.execute(() => {
      window.__workflowMarker = 'current-document';
    });
    for (const keys of [[Key.F5], [Key.Ctrl, 'r'], [Key.Ctrl, Key.Shift, 'r']]) {
      const action = browser.action('key');
      for (const key of keys) action.down(key);
      for (const key of [...keys].reverse()) action.up(key);
      await action.perform();
      await browser.executeAsync((done) => setTimeout(done, 150));
      assert.equal(await browser.execute(() => window.__workflowMarker), 'current-document');
      assert.equal(await editor.getValue(), 'Draft survives refresh');
    }
    const layout = await browser.execute(() => {
      const editor = document.querySelector('#main-editor textarea');
      const styles = getComputedStyle(editor);
      const region = editor.closest('#main-editor').getBoundingClientRect();
      const counter = document.querySelector('#main-editor [aria-label$="字符"]');
      return {
        resize: styles.resize,
        overflowY: styles.overflowY,
        counterInside: !!counter && counter.getBoundingClientRect().bottom <= region.bottom,
      };
    });
    assert.equal(layout.resize, 'none');
    assert.equal(layout.overflowY, 'auto');
    assert.equal(layout.counterInside, true);
    fs.writeFileSync(path.join(evidence, 'refresh-layout.json'), JSON.stringify(layout, null, 2));
    await editor.click();
    await browser.keys('Escape');
    assert.equal(await editor.getValue(), '');
  });

  it('moves selection and focus together and preserves textarea focus while navigating', async () => {
    await browser.$('[data-global-index="0"]').click();
    for (const index of [1, 2]) {
      await browser
        .action('key')
        .down(Key.Ctrl)
        .down(Key.ArrowDown)
        .up(Key.ArrowDown)
        .up(Key.Ctrl)
        .perform();
      await browser.$(`[data-global-index="${index}"][aria-selected="true"]`).waitForDisplayed();
      assert.equal((await browser.$$('[data-global-index][aria-selected="true"]')).length, 1);
      await browser.waitUntil(
        async () =>
          (await browser.execute(() =>
            document.activeElement?.getAttribute('data-global-index')
          )) === String(index)
      );
    }
    const editor = await browser.$('#main-editor textarea');
    await editor.click();
    await browser
      .action('key')
      .down(Key.Ctrl)
      .down(Key.ArrowUp)
      .up(Key.ArrowUp)
      .up(Key.Ctrl)
      .perform();
    await browser.$('[data-global-index="1"][aria-selected="true"]').waitForDisplayed();
    assert.equal(
      await browser.execute(
        () => document.activeElement === document.querySelector('#main-editor textarea')
      ),
      true
    );
    const toolbar = await browser.$('#main-editor [role="toolbar"]');
    const buttons = await toolbar.$$('button');
    await buttons[0].click();
    await browser.$('[data-global-index="0"][aria-selected="true"]').waitForDisplayed();
    await capture('keyboard-navigation');
  });

  it('offers phrases after completion and keeps memory empty when cancelled', async () => {
    await translateAndReview();
    assert.equal(await browser.$('[role="dialog"]').isExisting(), false);
    const editor = await browser.$('#main-editor textarea');
    await editor.setValue('Continue editing while reviewing');
    await browser.waitUntil(
      async () => (await browser.$$('[data-memory-entry-index]')).length === 1
    );
    assert.equal(
      await browser.execute(
        () => document.activeElement === document.querySelector('#main-editor textarea')
      ),
      true
    );
    await browser.keys('Escape');
    await capture('memory-review');
    assert.deepEqual(readMemory().memory, {});
    const requests = JSON.parse(
      fs.readFileSync(path.join(evidence, 'local-requests.json'), 'utf8')
    );
    const prompt = requests[0].messages.at(-1).content;
    const payload = JSON.parse(prompt.split('\n').at(-1));
    assert.equal(payload.entries[0].context, '["menu",["Toolbar action"]]');
    assert.deepEqual(payload.entries[0].phrase_rules, [
      { source: 'Open vault', translation: '开启库' },
    ]);
    assert.ok(!prompt.includes('庫を開く'));
    await browser.$('button=暂不入库').click();
    await waitReviewClosed();
    assert.deepEqual(readMemory().memory, {});
    assert.ok((await browser.$('body').getText()).includes('待确认'));
  });

  it('confirms only selected phrases in their language/context and preserves selection after removal', async () => {
    await browser.$('span[aria-label="待确认: 3"]').click();
    await browser.$('button[aria-label="移除所有待确认"]').click();
    const rows = await translateAndReview();
    await rows[0].$('input[type="checkbox"]').click();
    await (await browser.$('[data-testid="memory-admission-panel"]'))
      .$('button=确认并入库')
      .click();
    await browser.waitUntil(
      async () => (await browser.$$('[data-memory-entry-index]')).length === 1
    );
    await browser.$('button=暂不入库').click();
    await waitReviewClosed();
    const memory = readMemory();
    assert.equal(Object.keys(memory.memory).length, 1);
    const [[key, value]] = Object.entries(memory.memory);
    assert.deepEqual(JSON.parse(key), ['Save file', 'toolbar', 'zh-Hans']);
    assert.equal(value, '保存文件');
    await browser.$('span[aria-label="已翻译: 1"]').click();
    await browser.$('[data-global-index="1"]').click();
    await browser.$('button[aria-label="移除所有已翻译"]').click();
    await browser.$('[data-global-index][aria-selected="true"]').waitForDisplayed();
    assert.ok(
      (await browser.$('[data-global-index][aria-selected="true"]').getText()).includes('Save file')
    );
    await browser.$('button[aria-label^="翻译选中条目"]').waitForDisplayed();
    await browser.keys('Escape');
    assert.equal(await browser.$('[data-global-index][aria-selected="true"]').isExisting(), false);
    await capture('selection-after-remove');
  });

  it('puts memory hits into review and keeps Ctrl+Shift+R as a retranslation action', async () => {
    await browser.$('button[aria-label="批量翻译"]').click();
    await browser.$('span[aria-label="待确认: 3"]').waitForDisplayed();
    await browser.$('span[aria-label="待确认: 3"]').click();
    const row = await browser.$('[data-global-index="1"]');
    assert.ok((await row.getText()).includes('记忆库'));
    assert.equal(await browser.$('[data-testid="editor-review-status"]').getText(), '待确认');
    assert.equal(await browser.$('span[aria-label="已翻译: 0"]').isExisting(), true);
    assert.equal(Object.keys(readMemory().memory).length, 1);
    const editor = await browser.$('#main-editor textarea');
    await editor.click();
    await browser.action('key').down(Key.Ctrl).down(Key.Enter).up(Key.Enter).up(Key.Ctrl).perform();
    await browser.$('span[aria-label="已翻译: 1"]').waitForDisplayed();
    assert.equal(await browser.$('[data-testid="editor-review-status"]').getText(), '已翻译');
    await browser.$('span[aria-label="已翻译: 1"]').click();
    await browser.$('button[aria-label="移除所有已翻译"]').click();
    await browser.$('button[aria-label="批量翻译"]').click();
    await browser.$('span[aria-label="待确认: 3"]').waitForDisplayed();
    await browser.$('span[aria-label="待确认: 3"]').click();
    assert.equal(await browser.$('[data-testid="editor-review-status"]').getText(), '待确认');
    await browser.$('[data-global-index="1"]').click();
    const before = JSON.parse(
      fs.readFileSync(path.join(evidence, 'local-requests.json'), 'utf8')
    ).length;
    await browser
      .action('key')
      .down(Key.Ctrl)
      .down(Key.Shift)
      .down('r')
      .up('r')
      .up(Key.Shift)
      .up(Key.Ctrl)
      .perform();
    await browser.$('[data-testid="memory-admission-panel"]').waitForDisplayed();
    const after = JSON.parse(
      fs.readFileSync(path.join(evidence, 'local-requests.json'), 'utf8')
    ).length;
    assert.equal(after, before + 1);
    assert.equal(await browser.execute(() => window.__workflowMarker), 'current-document');
    const panel = await browser.$('[data-testid="memory-admission-panel"]');
    const checkbox = await panel.$('input[type="checkbox"]');
    await checkbox.click();
    await browser
      .action('key')
      .down(Key.Ctrl)
      .down(Key.ArrowDown)
      .up(Key.ArrowDown)
      .up(Key.Ctrl)
      .perform();
    assert.equal(
      await browser.execute(() =>
        document.querySelector('#main-editor [role="toolbar"]').textContent.includes('条目 2')
      ),
      true
    );
    await capture('nonblocking-memory-review');
    const normalAnimation = await panel.getCSSProperty('animation-duration');
    assert.equal((await panel.getCSSProperty('animation-name')).value, 'workspace-reveal');
    const originalPreference = await browser.execute(
      () => matchMedia('(prefers-reduced-motion: reduce)').matches
    );
    await withReducedMotion(async () => {
      const reduced = await browser.execute(() => {
        const panel = document.querySelector('[data-testid="memory-admission-panel"]');
        const button = panel.querySelector('button');
        return {
          matches: matchMedia('(prefers-reduced-motion: reduce)').matches,
          panelDuration: getComputedStyle(panel).animationDuration,
          buttonDuration: getComputedStyle(button).transitionDuration,
        };
      });
      assert.equal(reduced.matches, true);
      assert.ok(parseFloat(reduced.panelDuration) <= 0.001);
      assert.ok(
        reduced.buttonDuration.split(',').every((duration) => parseFloat(duration) <= 0.001)
      );
      fs.writeFileSync(
        path.join(evidence, 'reduced-motion.json'),
        JSON.stringify({ normalAnimation, reduced }, null, 2)
      );
    });
    await browser.waitUntil(
      async () =>
        (await browser.execute(() => matchMedia('(prefers-reduced-motion: reduce)').matches)) ===
        originalPreference
    );
    await browser.setWindowSize(1080, 860);
    assert.equal(await browser.$('[role="dialog"]').isExisting(), false);
    const toggle = await browser.$('button[aria-controls="workspace-assistant"]');
    await toggle.waitForDisplayed();
    assert.ok((await toggle.getText()).includes('待入库 1'));
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await capture('compact-review-indicator');
    await toggle.click();
    const drawer = await browser.$('.ant-drawer-section');
    await drawer.waitForDisplayed();
    assert.equal(await drawer.getAttribute('aria-modal'), 'false');
    assert.equal(await browser.$('.ant-drawer-mask').isExisting(), false);
    const compactEditor = await browser.$('#main-editor textarea');
    await compactEditor.click();
    await browser
      .action('key')
      .down(Key.Ctrl)
      .down(Key.ArrowUp)
      .up(Key.ArrowUp)
      .up(Key.Ctrl)
      .perform();
    await browser.$('[data-global-index="0"][aria-selected="true"]').waitForDisplayed();
    assert.equal(
      await browser.execute(
        () => document.activeElement === document.querySelector('#main-editor textarea')
      ),
      true
    );
    await browser.$('.ant-drawer-close').click();
    assert.equal(await toggle.getAttribute('aria-expanded'), 'false');
    await drawer.waitForDisplayed({ reverse: true });
    await browser.setWindowSize(1440, 960);
    await toggle.click();
    await browser.$('button=暂不入库').click();
  });

  it('updates theme option labels immediately when app language changes', async () => {
    await browser.$('[data-testid="menu-more"]').click();
    await browser.$('[data-testid="menu-settings-button"]').click();
    const content = await browser.$('[data-testid="settings-modal-content"]');
    await content.waitForDisplayed();
    await (await content.$$('.ant-tabs-tab-btn'))[2].click();
    await content.$('.ant-tabs-tabpane-active .ant-select').click();
    await browser.$('.ant-select-item-option[title="English"]').click();
    await browser.waitUntil(async () => (await content.getText()).includes('Appearance settings'));
    const themes = await content.$('.ant-segmented');
    const labels = await themes.getText();
    assert.ok(labels.includes('Light') && labels.includes('Dark') && labels.includes('System'));
    assert.ok(!/浅色|深色|跟随系统/.test(labels));
    await capture('appearance-english');
    await browser.$('.ant-modal-close').click();
  });
});
