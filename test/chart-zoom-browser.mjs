// Exercise the installed TradingView in a disposable local browser profile.
import assert from 'node:assert/strict';
import path from 'node:path';
import {chromium, webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
import {openingRange} from '../../front/src/modules/financial-chart/opening-range.mjs';
const backend = path.resolve(import.meta.dirname, '..');
const session = await preview({
  backend,
  front: path.resolve(backend, '../front'),
  build: !process.argv.includes('--reuse-build'),
});
const selector = '.native-chart-host[data-ready=true]';
const chrome = process.env.BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const options = {
  viewport: {width: 390, height: 844},
  isMobile: true,
  hasTouch: true,
  locale: 'fa-IR',
  serviceWorkers: 'block',
  timezoneId: 'Asia/Tehran',
  reducedMotion: 'reduce',
};
const shot = async (page, name) => {
  if (process.env.ZOOM_QA_DIR) await page.screenshot({path: path.join(process.env.ZOOM_QA_DIR, name + '.png')});
};
async function open(ctx, route) {
  const i = session.cookie.indexOf('=');
  await ctx.addCookies([
    {name: session.cookie.slice(0, i), value: session.cookie.slice(i + 1), url: session.origin, httpOnly: true},
  ]);
  const page = await ctx.newPage();
  await page.goto(session.origin + route, {waitUntil: 'domcontentloaded'});
  await page.locator(selector).first().waitFor({timeout: 90000});
  await page.locator('.app-splash').waitFor({state: 'hidden', timeout: 45000});
  await page.waitForTimeout(500);
  return page;
}
const state = (page) =>
  page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const h = el.financialChart,
        c = h.nativeWidget.activeChart(),
        t = c.getTimeScale(),
        pane = c.getPanes().find((p) => p.hasMainSeries()),
        y = pane.getMainSourcePriceScale();
      const range = c.getVisibleRange(),
        prices = y.getVisiblePriceRange();
      const visible = h.datafeed
        .describe()
        .main.bars.filter((b) => b.time / 1000 >= range.from && b.time / 1000 <= range.to);
      return {
        recent: h.datafeed
          .describe()
          .main.bars.slice(-64)
          .map((b) => b.time),
        range,
        spacing: t.barSpacing(),
        offset: t.rightOffset(),
        auto: y.isAutoScale(),
        prices,
        height: pane.getHeight(),
        width: t.width(),
        count: visible.length,
        low: Math.min(...visible.map((b) => b.low ?? b.close)),
        high: Math.max(...visible.map((b) => b.high ?? b.close)),
        saved: Object.keys(localStorage).filter(
          (k) => k.startsWith('gpp-native-viewport:') && k.includes(h.getState().surface),
        ).length,
      };
    });
function fresh(view) {
  const today = new Intl.DateTimeFormat('sv-SE', {timeZone: 'Asia/Tehran'}).format(new Date());
  const recent = openingRange(
    today,
    view.recent.map((time) => ({time})),
  );
  // Daily symbol calendars omit weekends, and a closed market may skip a session.
  for (const k of ['from', 'to']) assert.ok(Math.abs(view.range[k] - recent[k]) <= 4 * 86400, JSON.stringify(view));
  assert.equal(view.saved, 0);
  assert.ok(view.auto);
  assert.ok(view.count >= 2 && view.low >= view.prices.from && view.high <= view.prices.to, JSON.stringify(view));
  assert.ok((view.high - view.low) / (view.prices.to - view.prices.from) > 0.18, JSON.stringify(view));
}
function same(before, after) {
  const debug = JSON.stringify({before, after});
  assert.deepEqual(after.range, before.range, debug);
  assert.equal(after.auto, before.auto, debug);
  assert.ok(Math.abs(after.width / after.spacing - before.width / before.spacing) < 0.06, debug);
  assert.ok(Math.abs(after.offset - before.offset) < 0.06, debug);
  if (!before.auto)
    for (const edge of ['from', 'to']) {
      const pixel = (before.prices.to - before.prices.from) / before.height;
      assert.ok(Math.abs(after.prices[edge] - before.prices[edge]) <= pixel, debug);
    }
}
async function setManual(page) {
  await page
    .locator(selector)
    .first()
    .evaluate((el) => {
      const c = el.financialChart.nativeWidget.activeChart();
      const y = c
        .getPanes()
        .find((p) => p.hasMainSeries())
        .getMainSourcePriceScale();
      const r = y.getVisiblePriceRange(),
        pad = (r.to - r.from) * 0.18;
      y.setAutoScale(false);
      y.setVisiblePriceRange({from: r.from - pad, to: r.to + 2 * pad});
    });
  await page.waitForTimeout(70);
}
async function pinch(page) {
  const pane = page.locator(selector).first().frameLocator('iframe').locator('[data-qa-id="pane-top-canvas"]').first();
  await pane.scrollIntoViewIfNeeded();
  const box = await pane.boundingBox();
  const input = await page.context().newCDPSession(page);
  const points = (distance) =>
    [1, 2].map((id, i) => ({id, x: box.x + box.width * 0.42 + (i ? distance : -distance), y: box.y + box.height / 2}));
  try {
    await input.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: [points(24)[0]]});
    await input.send('Input.dispatchTouchEvent', {type: 'touchStart', touchPoints: points(24)});
    for (const distance of [30, 39, 45, 51])
      await input.send('Input.dispatchTouchEvent', {type: 'touchMove', touchPoints: points(distance)});
    await input.send('Input.dispatchTouchEvent', {type: 'touchEnd', touchPoints: []});
  } finally {
    await input.detach();
  }
  await page.waitForTimeout(500);
  assert.equal(await page.evaluate(() => visualViewport.scale), 1);
}
async function mobile() {
  const persistent = () =>
    chromium.launchPersistentContext(path.join(session.directory, 'zoom-profile'), {
      ...options,
      executablePath: chrome,
      headless: true,
    });
  let ctx = await persistent(),
    page;
  try {
    page = await open(ctx, '/data/gold');
    const first = await state(page);
    fresh(first);
    await shot(page, 'gold-default');
    await pinch(page);
    const zoom = await state(page);
    assert.ok(zoom.spacing > first.spacing * 1.1);
    assert.equal(zoom.saved, 1);
    await setManual(page);
    const original = await state(page);
    assert.equal(original.auto, false);
    await shot(page, 'gold-custom');
    await page.close();
    await ctx.close();
    ctx = await persistent();
    page = await open(ctx, '/data/gold');
    const reopened = await state(page);
    same(original, reopened);
    await shot(page, 'gold-restored');
    console.log('PASS mobile Chromium pinch, price-only edit, complete browser shutdown and reopen');
    for (const [width, height] of [
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewportSize({width, height});
      await page.waitForFunction(
        (mobile) => document.querySelector('.native-chart-host[data-ready=true]')?.dataset.mobile === String(mobile),
        width < 650,
        {timeout: 50000},
      );
      await page.waitForTimeout(600);
    }
    same(original, await state(page));
    console.log('PASS rotation and return to portrait');
    await page.close();
    page = await open(ctx, '/?section=dashboard-usd');
    fresh(await state(page));
    await setManual(page);
    const card = await state(page);
    await page.close();
    page = await open(ctx, '/?section=dashboard-usd');
    same(card, await state(page));
    console.log('PASS dashboard card, no calendar extension data, standalone price adjustment');
  } catch (e) {
    if (page && !page.isClosed()) await shot(page, 'failed');
    throw e;
  } finally {
    await ctx.close();
  }
}
async function desktop() {
  const browser = await webkit.launch();
  try {
    const ctx = await browser.newContext({
      ...options,
      isMobile: false,
      hasTouch: false,
      viewport: {width: 1440, height: 900},
    });
    let page = await open(ctx, '/data/usd');
    fresh(await state(page));
    const host = page.locator(selector).first();
    await host.evaluate(async (el) => {
      const c = el.financialChart.nativeWidget.activeChart(),
        t = c.getTimeScale();
      await c.setVisibleRange({from: Date.UTC(2025, 1, 1) / 1000, to: Date.UTC(2025, 3, 1) / 1000});
      t.setBarSpacing(t.barSpacing() * 1.08);
      t.setRightOffset(t.rightOffset() - 0.35);
    });
    await page.waitForTimeout(350);
    await setManual(page);
    const original = await state(page);
    assert.ok(original.count > 10);
    await page.close();
    page = await open(ctx, '/data/usd');
    same(original, await state(page));
    console.log('PASS WebKit USD archive, fractional spacing, manual bounds after reopen');
  } finally {
    await browser.close();
  }
}
try {
  await mobile();
  await desktop();
} finally {
  await session.stop();
}
