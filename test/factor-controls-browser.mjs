import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {chromium, webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend = fileURLToPath(new URL('../', import.meta.url));
const front = path.join(backend, '../front');
const capture = process.env.FACTOR_QA_CAPTURE_DIR;
const session = await preview({backend, front, build: !process.argv.includes('--reuse-build')});
const fixtureApi = 'http://127.0.0.1:3415/api';

async function request(route, {cookie = session.cookie, method = 'GET', body} = {}) {
  const response = await fetch(fixtureApi + route, {
    method,
    headers: {Cookie: cookie, Origin: session.origin, 'Content-Type': 'application/json'},
    body: body && JSON.stringify(body),
  });
  assert.ok(response.ok, route + ': ' + response.status);
  return {data: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]};
}

async function setBoard(resource, cookie = session.cookie) {
  let {data: board} = await request('/chart-board', {cookie});
  const update = async operation => {
    ({data: board} = await request('/chart-board', {cookie, method: 'PUT', body: {
      requestId: randomUUID(), expectedRevision: board.revision, operation,
    }}));
  };
  for (const section of board.sections) await update({type: 'removeSection', sectionId: section.id});
  await update({type: 'addSection', columns: 1, resource});
}

async function actor(username, permissions) {
  const password = randomBytes(25).toString('base64url');
  await request('/admin/users', {method: 'POST', body: {username, password, name: 'نمایش آزمایشی عوامل', permissions}});
  return (await request('/auth/login', {cookie: '', method: 'POST', body: {username, password}})).cookie;
}

async function openChart(browser, width, cookie = session.cookie) {
  const mobile = width < 600;
  const context = await browser.newContext({
    viewport: {width, height: mobile ? 844 : 900}, isMobile: mobile, hasTouch: mobile,
    locale: 'fa-IR', timezoneId: 'Asia/Tehran', reducedMotion: 'reduce', serviceWorkers: 'block',
  });
  const separator = cookie.indexOf('=');
  await context.addCookies([{name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: session.origin, httpOnly: true}]);
  const page = await context.newPage();
  await page.goto(session.origin);
  await page.locator('.native-chart-host[data-ready=true]').waitFor({timeout: 90000});
  await page.locator('.app-splash').waitFor({state: 'hidden', timeout: 30000});
  return {context, page};
}

const controls = page => page.getByRole('group', {name: 'نمایش اجزای نمودار', exact: true});
const trigger = page => controls(page).getByRole('button', {name: 'عوامل نمودار', exact: true});
const menu = page => page.getByRole('dialog', {name: 'عوامل نمودار', exact: true});

async function fits(page) {
  await page.waitForFunction(() => {
    const rect = document.querySelector('.chart-popover.factor-picker')?.getBoundingClientRect();
    const support = document.querySelector('.bug-float')?.getBoundingClientRect();
    const overlapsSupport = rect && support?.width && rect.right > support.left && rect.left < support.right &&
      rect.bottom > support.top && rect.top < support.bottom;
    return rect && rect.left >= 0 && rect.top >= 0 && rect.right <= innerWidth + 1 && rect.bottom <= innerHeight + 1 && !overlapsSupport;
  }, null, {timeout: 5000});
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
  assert.ok(await menu(page).locator('.factor-picker-content').evaluate(el => el.scrollWidth <= el.clientWidth + 1));
}

try {
  if (capture) await mkdir(capture, {recursive: true});
  const dollarCookie = await actor('factor_editor', ['usd.factors.write']);
  const limitedCookie = await actor('factor_viewer', ['gold.factors.read']);
  await setBoard('gold');
  await setBoard('usd', dollarCookie);
  await setBoard('gold', limitedCookie);
  for (const {engine, width, asset, factor} of [
    {engine: 'chromium', width: 1440, asset: 'gold', factor: 'Y2'},
    {engine: 'webkit', width: 390, asset: 'usd', factor: 'HeratChange'},
  ]) {
    const browser = engine === 'webkit' ? await webkit.launch() :
      await chromium.launch({executablePath: process.env.BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'});
    try {
      const {context, page} = await openChart(browser, width, asset === 'usd' ? dollarCookie : session.cookie);
      const writes = [];
      const selection = asset === 'gold' ? '/api/models/forecast-selection' : '/api/usd-models/forecast-selection';
      page.on('request', request => {
        if (request.method() === 'PUT' && new URL(request.url()).pathname === selection) writes.push(request.postDataJSON());
      });

      for (const label of ['نمایش قیمت واقعی', 'نمایش پیش‌بینی', 'نمایش هالهٔ پیش‌بینی']) {
        assert.ok(await controls(page).getByRole('button', {name: label, exact: true}).isVisible());
      }
      await trigger(page).waitFor();
      assert.equal(await menu(page).count(), 0);
      if (width < 600) await trigger(page).tap();
      else {
        await trigger(page).focus();
        await page.keyboard.press('Enter');
      }
      await menu(page).waitFor();
      assert.equal(await menu(page).getByRole('button', {name: 'جزئیات عوامل', exact: true}).count(), 0);
      assert.deepEqual(await menu(page).getByRole('columnheader').allTextContents(), ['عامل', 'نمایش', 'اعمال در فرمول']);
      await fits(page);
      if (width < 600) {
        await page.setViewportSize({width: 320, height: 844});
        await fits(page);
        await page.setViewportSize({width, height: 844});
      }

      const row = menu(page).locator('tr[data-factor-id="' + factor + '"]');
      const visibility = row.getByRole('switch', {name: 'نمایش نمودار ' + factor, exact: true});
      const formula = row.getByRole('switch', {name: 'استفاده از ' + factor + ' در فرمول', exact: true});
      const initialFormula = await formula.getAttribute('aria-checked');
      assert.equal(await row.getByRole('switch').count(), 2);
      assert.match(await row.getByRole('link').getAttribute('href'), /^\/factors\/[^?]+\?.*snapshotId=/);
      assert.equal(await row.getByRole('link').getAttribute('target'), '_blank');

      await visibility.click();
      assert.equal(await visibility.getAttribute('aria-checked'), 'true');
      assert.equal(await formula.getAttribute('aria-checked'), initialFormula);
      await page.waitForFunction(factor => document.querySelector('.native-chart-host')?.financialChart?.getState().series.some(series => series.name === 'factor:' + factor), factor);
      assert.equal(writes.length, 0);
      if (capture) {
        await menu(page).locator('.factor-picker-content').evaluate(el => {el.scrollTop = 0;});
        await page.screenshot({path: path.join(capture, 'factors-' + asset + '.png'), animations: 'disabled'});
      }

      const saved = page.waitForResponse(response => response.request().method() === 'PUT' && response.url().endsWith(selection));
      await formula.click();
      assert.ok((await saved).ok());
      assert.equal(writes.length, 1);
      assert.equal(writes[0].featureIds.includes(factor), initialFormula !== 'true');
      assert.equal(await visibility.getAttribute('aria-checked'), 'true');

      await page.keyboard.press('Escape');
      await menu(page).waitFor({state: 'hidden'});
      assert.equal(await trigger(page).getAttribute('aria-expanded'), 'false');
      await context.close();

      if (engine === 'webkit') {
        const {context: limitedContext, page: limitedPage} = await openChart(browser, width, limitedCookie);
        await trigger(limitedPage).tap();
        const limitedRow = menu(limitedPage).locator('tr[data-factor-id=Y2]');
        await limitedRow.waitFor();
        assert.ok(await limitedRow.getByRole('switch', {name: 'استفاده از Y2 در فرمول'}).isDisabled());
        assert.ok(await limitedRow.getByRole('switch', {name: 'نمایش نمودار Y2'}).isEnabled());
        await limitedContext.close();
      }
      console.log('PASS ' + engine + ': ' + asset + ' factor dropdown, independent display/formula switches and viewport fit');
    } finally {
      await browser.close();
    }
  }
} finally {
  await session.stop();
}
