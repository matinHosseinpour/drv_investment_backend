import {chromium, webkit} from 'playwright';
import path from 'node:path';
import {readFile} from 'node:fs/promises';
import assert from 'node:assert/strict';
import {preview} from '../tools/release-preview.mjs';
const backend = path.resolve(import.meta.dirname, '..');
const session = await preview({
  backend,
  front: path.resolve(backend, '../front'),
  mockSms: true,
  build: !process.argv.includes('--reuse-build'),
});
const shot = (p, n) =>
  process.env.ALERT_CAPTURE ? p.screenshot({path: path.join(process.env.ALERT_CAPTURE, n + '.png')}) : null;
async function check(engine, width) {
  const browser = await engine.launch(
    engine === chromium
      ? {
          executablePath:
            process.env.BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
        }
      : {},
  );
  let page;
  try {
    const c = await browser.newContext({
      viewport: {width, height: width > 600 ? 920 : 844},
      isMobile: width < 600,
      hasTouch: width < 600,
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      locale: 'fa-IR',
      timezoneId: 'Asia/Tehran',
      colorScheme: width > 600 ? 'light' : 'dark',
    });
    const i = session.cookie.indexOf('=');
    await c.addCookies([
      {name: session.cookie.slice(0, i), value: session.cookie.slice(i + 1), url: session.origin, httpOnly: true},
    ]);
    page = await c.newPage();
    page.setDefaultTimeout(10500);
    const errors = [];
    let rotating = false;
    page.on('pageerror', (e) => {
      // WebKit can defer ResizeObserver delivery to the next layout frame on rotation.
      if (rotating && e.message === 'ResizeObserver loop completed with undelivered notifications.') return;
      errors.push(e.message);
    });
    const btn = (n) => page.getByRole('button', {name: n, exact: true});
    await page.goto(session.origin + '/data/usd', {waitUntil: 'domcontentloaded'});
    const main = page.locator('[data-sim-chart=main]').first();
    const host = main.locator('.native-chart-host[data-ready=true]');
    await host.waitFor({timeout: 80000});
    await page.locator('.app-splash').waitFor({state: 'hidden', timeout: 45000});
    await host.evaluate((el) => (window.startChart = el.financialChart.nativeWidget.activeChart().symbol()));
    await shot(page, 'toolbar-' + width);
    if (width > 600) {
      const frame = host.frameLocator('iframe').first();
      await frame.locator('[data-qa-id="pane-top-canvas"]').first().click({button: 'right'});
      const command = frame.getByText(/^هشدار قیمت در /).first();
      await command.waitFor({timeout: 3500});
      await shot(page, 'context-' + width);
      await command.click();
      const picked = page.getByLabel('قیمت هدف', {exact: true});
      await picked.waitFor();
      assert.ok(+(await picked.inputValue()).replaceAll(',', '') > 0);
      await btn('بستن هشدار قیمت').click();
    }
    await main.locator('.alert-launch').click();
    const input = page.getByLabel('قیمت هدف', {exact: true});
    await input.waitFor();
    await shot(page, 'form-' + width);
    const checkFit = async () => {
      assert.ok(
        await page.locator('.price-alert-sheet').evaluate((el) => {
          const r = el.getBoundingClientRect();
          return (
            r.top >= -1 &&
            r.bottom <= innerHeight + 1 &&
            r.left >= -1 &&
            r.right <= innerWidth + 1 &&
            el.scrollWidth <= el.clientWidth + 1 &&
            el.querySelector('.alert-scroll').scrollWidth <= el.querySelector('.alert-scroll').clientWidth + 1
          );
        }),
        'dialog overflow ' + JSON.stringify(page.viewportSize()),
      );
    };
    await checkFit();
    await btn('+1%').click();
    assert.ok((await input.inputValue()).includes(','));
    if (width < 600) {
      rotating = true;
      for (const [w, h] of [
        [320, 568],
        [844, 390],
        [390, 844],
      ]) {
        await page.setViewportSize({width: w, height: h});
        await page.waitForTimeout(450);
        await shot(page, 'size-' + w);
        await checkFit();
        assert.ok(
          await page.locator('.price-alert-sheet').evaluate((el) => {
            const support = document.querySelector('.bug-float').getBoundingClientRect();
            const dlg = el.getBoundingClientRect();
            return (
              support.left >= dlg.right ||
              support.right <= dlg.left ||
              support.top >= dlg.bottom - 1 ||
              support.bottom <= dlg.top
            );
          }),
          'support overlaps dialog ' + w,
        );
      }
      await host.waitFor();
      await page.waitForTimeout(1200);
      rotating = false;
    }
    await btn('انتخاب روی نمودار').click();
    const plot = main.locator('.alert-levels.picking');
    await plot.waitFor();
    await shot(page, 'pick-' + width);
    await plot.click();
    await input.waitFor();
    assert.ok(+(await input.inputValue()).replaceAll(',', '') > 0);
    await shot(page, 'picked-' + width);
    if (width > 600) {
      await page.getByLabel('شمارهٔ موبایل', {exact: true}).fill('۰۹۱۲۰۰۰۰۰۰۰');
      await btn('ثبت در حساب').click();
      await btn('ارسال کد تأیید به این شماره').click();
      const otp = page.getByLabel('کد تأیید', {exact: true});
      await otp.waitFor();
      await btn('بستن هشدار قیمت').click();
      await main.locator('.alert-launch').click();
      await input.fill('۲٬۸۰۰٬۰۰۰');
      await otp.waitFor();
      await otp.fill(await readFile(path.join(session.directory, 'preview-code'), 'utf8'));
      await btn('تأیید کد').click();
    }
    await btn('ثبت هشدار پیامکی').click();
    const row = page.locator('.alert-list article').first();
    await row.waitFor();
    assert.equal(await row.getAttribute('data-status'), 'active');
    await shot(page, 'list-' + width);
    await btn('ویرایش').click();
    await input.waitFor();
    await page.getByLabel('اعتبار هشدار').selectOption('7');
    await btn('ذخیره و فعال‌سازی').click();
    await row.waitFor();
    await btn('توقف').click();
    await btn('فعال‌سازی').click();
    await btn('توقف').waitFor();
    await btn('بازگشت به نمودار').click();
    await main.locator('.alert-rule[data-level]').first().waitFor({state: 'visible'});
    assert.ok(await host.evaluate((el) => el.financialChart.nativeWidget.activeChart().symbol() === window.startChart));
    await main.locator('.alert-rule[data-level] button').first().click();
    await btn('ذخیره و فعال‌سازی').waitFor();
    await btn('بستن هشدار قیمت').click();
    await main.locator('.alert-launch').click();
    await page.locator('.alert-tabs button').last().click();
    await btn('حذف هشدار').click();
    await btn('حذف').click();
    await page.locator('.alert-empty').waitFor();
    await btn('بازگشت به نمودار').click();
    if (width > 600) {
      for (const [href, scope, unit] of [
        ['/?section=dashboard-usd', '.dash-detail', 'ریال'],
        ['/data/gold', '[data-sim-chart=main]', 'دلار'],
      ]) {
        await page.goto(session.origin + href, {waitUntil: 'domcontentloaded'});
        await page
          .locator(scope + ' .native-chart-host[data-ready=true]')
          .first()
          .waitFor({timeout: 80000});
        await page.locator('.app-splash').waitFor({state: 'hidden', timeout: 45000});
        await page
          .locator(scope + ' .alert-launch')
          .first()
          .click();
        await page.locator('.alert-value').waitFor();
        assert.ok((await page.locator('.alert-value span').innerText()).includes(unit));
        await btn('بستن هشدار قیمت').click();
      }
    }
    assert.deepEqual(errors, []);
    console.log('PASS', width, 'pick, submit, pause/resume, marker, delete');
  } catch (e) {
    if (page) await shot(page, 'failed-' + width);
    throw e;
  } finally {
    await browser.close();
  }
}
try {
  await check(chromium, 1440);
  await check(webkit, 390);
} finally {
  await session.stop();
}
