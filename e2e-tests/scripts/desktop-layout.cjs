'use strict';

const fs = require('node:fs');
const path = require('node:path');

const viewport = { width: 1440, height: 900 };
const visualArtifacts = path.resolve(__dirname, '../.artifacts/visual');

async function setDesktopViewport(page) {
  const nativeSize =
    process.env.E2E_DESKTOP_NARROW_WINDOW === '1' ? { width: 1024, height: 768 } : viewport;
  const matchesViewport = ({ width, height }) => innerWidth === width && innerHeight === height;
  await page.evaluate(
    (size) =>
      window.__TAURI_INTERNALS__.invoke('plugin:window|set_size', {
        label: 'main',
        value: { Logical: size },
      }),
    nativeSize
  );
  try {
    await page.waitForFunction(matchesViewport, nativeSize, { timeout: 1500 });
  } catch (error) {
    if (error.name !== 'TimeoutError') throw error;
  }
  const native = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    screenWidth: screen.availWidth,
    screenHeight: screen.availHeight,
  }));
  if (
    native.width !== viewport.width ||
    native.height !== viewport.height ||
    native.screenWidth < viewport.width ||
    native.screenHeight < viewport.height
  ) {
    // The override lives on this isolated page's CDP session.
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setDeviceMetricsOverride', {
      ...viewport,
      deviceScaleFactor: 0,
      mobile: false,
    });
    console.log('CDP viewport override: ' + JSON.stringify({ native, viewport }));
  }
  await page.waitForFunction(matchesViewport, viewport);
}

async function stableBounds(locator, { enterViewport = false } = {}) {
  await locator.waitFor({ state: 'visible' });
  return locator.evaluate(
    (element, enterViewport) =>
      new Promise((resolve, reject) => {
        let frame;
        let previous = [];
        let stable = 0;
        const timeout = setTimeout(() => {
          cancelAnimationFrame(frame);
          reject(new Error('Element bounds did not settle: ' + JSON.stringify(previous)));
        }, 5000);
        const sample = () => {
          const bounds = element.getBoundingClientRect();
          const next = [bounds.x, bounds.y, bounds.width, bounds.height];
          const inViewport =
            bounds.right > 0 &&
            bounds.bottom > 0 &&
            bounds.left < innerWidth &&
            bounds.top < innerHeight;
          const visible =
            element.isConnected &&
            bounds.width > 0 &&
            bounds.height > 0 &&
            element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) &&
            (!enterViewport || inViewport);
          let moving = false;
          for (let node = element; node && !moving; node = node.parentElement) {
            moving = node
              .getAnimations()
              .some(
                (animation) =>
                  (animation.pending || animation.playState === 'running') &&
                  Number.isFinite(animation.effect?.getComputedTiming().endTime)
              );
          }
          stable =
            visible && !moving && next.every((value, i) => Math.abs(value - previous[i]) < 0.01)
              ? stable + 1
              : 0;
          previous = next;
          if (stable >= 2) {
            clearTimeout(timeout);
            resolve(bounds.toJSON());
          } else {
            frame = requestAnimationFrame(sample);
          }
        };
        frame = requestAnimationFrame(sample);
      }),
    enterViewport
  );
}

const failurePath = (name) => path.join(visualArtifacts, 'failure-' + name + '.png');

function clearFailureEvidence(name) {
  fs.rmSync(failurePath(name), { force: true });
}

async function recordFailureEvidence(page, name) {
  if (!page || page.isClosed()) {
    console.error('[desktop E2E] ' + name + ': no live WebView2 page for failure evidence');
    return;
  }
  const target = failurePath(name);
  const [layout, screenshot] = await Promise.allSettled([
    page.evaluate(() => ({
      page: location.pathname,
      innerWidth,
      innerHeight,
      screen: { width: screen.availWidth, height: screen.availHeight },
      targets: [
        ...document.querySelectorAll(
          '.ant-modal, .ant-modal-wrap, .ant-popover, [role="dialog"], #main-editor [role="region"], :focus'
        ),
      ]
        .slice(0, 20)
        .map((node) => {
          const { opacity, transform, visibility } = getComputedStyle(node);
          return {
            label: node.getAttribute('aria-label'),
            className: node.getAttribute('class'),
            bounds: node.getBoundingClientRect().toJSON(),
            opacity,
            transform,
            visibility,
          };
        }),
    })),
    (async () => {
      fs.mkdirSync(visualArtifacts, { recursive: true });
      return page.screenshot({ path: target, scale: 'css', timeout: 5000 });
    })(),
  ]);
  const details = layout.status === 'fulfilled' ? JSON.stringify(layout.value) : layout.reason;
  console.error('[desktop E2E] ' + name + ' layout:', details);
  if (screenshot.status === 'fulfilled') console.error('[desktop E2E] screenshot:', target);
  else console.error('[desktop E2E] screenshot failed:', screenshot.reason);
}

module.exports = {
  viewport,
  visualArtifacts,
  setDesktopViewport,
  stableBounds,
  clearFailureEvidence,
  recordFailureEvidence,
};
