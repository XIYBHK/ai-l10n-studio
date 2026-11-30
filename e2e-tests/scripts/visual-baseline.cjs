'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const artifacts = path.resolve(__dirname, '../.artifacts/visual');
const diffs = path.resolve(__dirname, '../.artifacts/diff');
const baselines = path.resolve(__dirname, '../baselines');

const viewport = { width: 1440, height: 900 };
const screenshotOptions = { animations: 'disabled', caret: 'hide', scale: 'css' };
const maxChannelDelta = 12;
const maxChangedRatio = 0.001;

async function capture(page) {
  await page.mouse.move(1, 1);
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.ant-message-notice, .ant-tooltip')].every(
      (element) =>
        element.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true }) === false
    )
  );
  await page.evaluate(() =>
    document.fonts.ready.then(
      () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    )
  );
  return page.screenshot(screenshotOptions);
}

async function assertViewport(page, ...controls) {
  const metrics = await page.evaluate(() => ({
    width: innerWidth,
    height: innerHeight,
    root: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
    client: document.documentElement.clientWidth,
    outside: [...document.querySelectorAll('body *')]
      .flatMap((element) => {
        const { left, right } = element.getBoundingClientRect();
        return right > document.documentElement.clientWidth
          ? [{ name: element.tagName, classes: element.getAttribute('class'), left, right }]
          : [];
      })
      .slice(0, 12),
  }));
  assert.deepEqual({ width: metrics.width, height: metrics.height }, viewport);
  assert.ok(
    Math.max(metrics.root, metrics.body) <= metrics.client,
    'Page has horizontal overflow: ' + JSON.stringify(metrics)
  );
  for (const control of controls) await assertUnclipped(control);
}

async function assertUnclipped(locator) {
  await locator.waitFor();
  // Ant Design mounts the portal offscreen before aligning it to the trigger.
  const element = await locator.elementHandle();
  try {
    await locator.page().waitForFunction(
      (node) => {
        const box = node.getBoundingClientRect();
        return box.right > 0 && box.bottom > 0 && box.left < innerWidth && box.top < innerHeight;
      },
      element,
      { timeout: 3000 }
    );
  } finally {
    await element.dispose();
  }
  const { bounds, visible, width, height } = await locator.evaluate(
    (element) =>
      new Promise((resolve) => {
        const observer = new IntersectionObserver(([entry]) => {
          observer.disconnect();
          resolve({
            bounds: entry.boundingClientRect.toJSON(),
            visible: entry.intersectionRect.toJSON(),
            width: innerWidth,
            height: innerHeight,
          });
        });
        observer.observe(element);
      })
  );
  assert.ok(bounds.width > 0 && bounds.height > 0, 'Overlay has no visible area');
  assert.ok(
    bounds.left >= 0 && bounds.top >= 0 && bounds.right <= width && bounds.bottom <= height,
    'Overlay leaves the viewport: ' + JSON.stringify(bounds)
  );
  assert.ok(
    bounds.width - visible.width <= 0.5 && bounds.height - visible.height <= 0.5,
    'Overlay is clipped: ' + JSON.stringify({ bounds, visible })
  );
}

async function alignTops(left, right, label) {
  const [a, b] = await Promise.all([left.boundingBox(), right.boundingBox()]);
  assert.ok(a && b && a.width && b.width && a.height && b.height, label + ' must be visible');
  assert.ok(Math.abs(a.y - b.y) <= 2, label + ' vertical offset: ' + Math.abs(a.y - b.y) + 'px');
  assert.ok(a.x + a.width <= b.x, label + ' columns overlap or stack');
}

const encode = (png) => 'data:image/png;base64,' + png.toString('base64');
const decode = (url) => Buffer.from(url.split(',')[1], 'base64');

async function stackScreens(page, screenshots) {
  return decode(
    await page.evaluate(async (sources) => {
      const images = await Promise.all(
        sources.map(async (src) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          return image;
        })
      );
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(...images.map((image) => image.width));
      canvas.height = images.reduce((total, image) => total + image.height, 0);
      const context = canvas.getContext('2d');
      let y = 0;
      for (const image of images) {
        context.drawImage(image, 0, y);
        y += image.height;
      }
      return canvas.toDataURL();
    }, screenshots.map(encode))
  );
}

async function compare(page, expected, actual) {
  return page.evaluate(
    async ({ sources, maxChannelDelta, maxChangedRatio }) => {
      const images = await Promise.all(
        sources.map(async (src) => {
          const image = new Image();
          image.src = src;
          await image.decode();
          return image;
        })
      );
      const [reference, current] = images;
      const sizeMatches = reference.width === current.width && reference.height === current.height;
      const canvas = document.createElement('canvas');
      const width = (canvas.width = Math.max(reference.width, current.width));
      const height = (canvas.height = Math.max(reference.height, current.height));
      const context = canvas.getContext('2d', { willReadFrequently: true });
      context.drawImage(reference, 0, 0);
      const a = context.getImageData(0, 0, width, height).data;
      context.clearRect(0, 0, width, height);
      context.drawImage(current, 0, 0);
      const output = context.getImageData(0, 0, width, height);
      const b = output.data;
      let changed = 0;
      for (let i = 0; i < b.length; i += 4) {
        const differs =
          Math.max(
            Math.abs(a[i] - b[i]),
            Math.abs(a[i + 1] - b[i + 1]),
            Math.abs(a[i + 2] - b[i + 2]),
            Math.abs(a[i + 3] - b[i + 3])
          ) > maxChannelDelta;
        if (differs) changed++;
        const gray = Math.round((b[i] + b[i + 1] + b[i + 2]) / 6 + 110);
        b[i] = differs ? 255 : gray;
        b[i + 1] = differs ? 0 : gray;
        b[i + 2] = differs ? 90 : gray;
        b[i + 3] = 255;
      }
      const ratio = changed / (width * height);
      if (sizeMatches && ratio <= maxChangedRatio) return { sizeMatches, changed, ratio };
      context.putImageData(output, 0, 0);
      return { sizeMatches, changed, ratio, diff: canvas.toDataURL() };
    },
    { sources: [encode(expected), encode(actual)], maxChannelDelta, maxChangedRatio }
  );
}

function startVisualRun(names, { geometryOnly = false } = {}) {
  const update = process.env.UPDATE_VISUAL_BASELINES === '1';
  assert.ok(!geometryOnly || !update, 'Geometry-only runs cannot update visual baselines');
  fs.mkdirSync(artifacts, { recursive: true });
  fs.mkdirSync(diffs, { recursive: true });
  for (const name of names) {
    fs.rmSync(path.join(artifacts, name + '.png'), { force: true });
    fs.rmSync(path.join(diffs, name + '.png'), { force: true });
  }
  const recorded = new Map();
  return {
    async record(page, name, image) {
      assert.ok(names.includes(name), 'Unknown visual baseline ' + name);
      const actual = path.join(artifacts, name + '.png');
      const diff = path.join(diffs, name + '.png');
      fs.writeFileSync(actual, image);
      recorded.set(name, image);
      if (geometryOnly || update) return;
      const baseline = path.join(baselines, name + '.png');
      assert.ok(fs.existsSync(baseline), 'Missing baseline: ' + baseline);
      const result = await compare(page, fs.readFileSync(baseline), image);
      const difference = (result.ratio * 100).toFixed(4) + '%';
      if (result.diff) fs.writeFileSync(diff, decode(result.diff));
      assert.ok(
        !result.diff,
        name +
          ' failed pixel comparison (' +
          difference +
          ', size matches: ' +
          result.sizeMatches +
          '). Diff: ' +
          diff
      );
      console.log(name + ' pixel difference: ' + difference);
    },
    finish() {
      assert.deepEqual([...recorded.keys()], names, 'Visual run is incomplete');
      if (update) {
        fs.mkdirSync(baselines, { recursive: true });
        for (const [name, image] of recorded)
          fs.writeFileSync(path.join(baselines, name + '.png'), image);
      }
    },
  };
}

module.exports = {
  viewport,
  capture,
  assertViewport,
  assertUnclipped,
  alignTops,
  stackScreens,
  startVisualRun,
};
