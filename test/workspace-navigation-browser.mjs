import assert from 'node:assert/strict';
import {randomBytes, randomUUID} from 'node:crypto';
import {mkdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {chromium, webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';

const backend = fileURLToPath(new URL('../', import.meta.url));
const front = path.resolve(backend, '../front');
const chrome = process.env.BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const capture = process.env.WORKSPACE_QA_CAPTURE_DIR;
const session = await preview({backend, front, build: !process.argv.includes('--reuse-build')});

async function request(route, {cookie = session.cookie, method = 'GET', body} = {}) {
  const response = await fetch(session.origin + '/api' + route, {
    method,
    headers: {Cookie: cookie, Origin: session.origin, 'Content-Type': 'application/json'},
    body: body && JSON.stringify(body),
  });
  assert.equal(response.ok, true, route + ': ' + response.status);
  return {body: await response.json(), cookie: response.headers.get('set-cookie')?.split(';')[0]};
}

async function newContext(browser, cookie, width, mobile = false) {
  const context = await browser.newContext({
    viewport: {width, height: mobile ? 844 : 870},
    isMobile: mobile, hasTouch: mobile, serviceWorkers: 'block', reducedMotion: 'reduce', timezoneId: 'Asia/Tehran',
  });
  const separator = cookie.indexOf('=');
  await context.addCookies([{name: cookie.slice(0, separator), value: cookie.slice(separator + 1), url: session.origin, httpOnly: true}]);
  return context;
}

async function goto(page, route) {
  await page.goto(session.origin + route);
  await page.locator('[data-screen-ready=true]').first().waitFor({timeout: 30000});
  await page.locator('.app-splash').waitFor({state: 'hidden'});
}
const search = page => page.getByRole('dialog', {name: 'جست‌وجوی نماد و داده', exact: true});
const searchInput = page => search(page).getByRole('searchbox', {name: 'نام نماد یا داده'});
const noOverflow = page => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1);

async function verifyMobileViewport(page) {
  const selector = '[data-chart-detail=gold] [data-sim-chart=main] .native-chart-host[data-ready=true]';
  const plot = page.locator(selector);
  await plot.waitFor({timeout: 90000});
  const read = () => plot.evaluate(element => {
    const chart = element.financialChart.nativeWidget.activeChart();
    const time = chart.getTimeScale();
    const pane = chart.getPanes().find(item => item.hasMainSeries());
    const axis = pane.getMainSourcePriceScale();
    return {range: chart.getVisibleRange(), spacing: time.barSpacing(), offset: time.rightOffset(),
      prices: axis.getVisiblePriceRange(), auto: axis.isAutoScale(), height: pane.getHeight()};
  });
  await plot.evaluate(async element => {
    const chart = element.financialChart.nativeWidget.activeChart();
    await chart.setVisibleRange({from: Date.UTC(2025, 1, 1) / 1000, to: Date.UTC(2025, 3, 1) / 1000}, {rejectByTimeout: 5000});
    const scale = chart.getTimeScale();
    scale.setBarSpacing(scale.barSpacing() * 1.08);
    scale.setRightOffset(scale.rightOffset() - 0.35);
    const axis = chart.getPanes().find(item => item.hasMainSeries()).getMainSourcePriceScale();
    const prices = axis.getVisiblePriceRange();
    axis.setAutoScale(false);
    axis.setVisiblePriceRange({from: prices.from * 0.99, to: prices.to * 1.03});
  });
  await page.waitForFunction(selector => {
    const host = document.querySelector(selector);
    const chart = host?.financialChart?.nativeWidget.activeChart();
    const range = chart?.getVisibleRange();
    return Object.keys(localStorage).filter(key => key.startsWith('gpp-native-viewport:') && key.includes('detail-gold'))
      .map(key => JSON.parse(localStorage.getItem(key))[0])
      .some(view => view.auto === false && view.range.from === range?.from && view.range.to === range?.to);
  }, selector);
  const before = await read();
  await page.reload({waitUntil: 'domcontentloaded'});
  await plot.waitFor({timeout: 90000});
  const reopened = await read();
  assert.deepEqual(reopened.range, before.range);
  assert.equal(reopened.auto, false);
  assert.ok(Math.abs(reopened.spacing - before.spacing) < 0.01);
  assert.ok(Math.abs(reopened.offset - before.offset) < 0.02);
  const onePixel = (before.prices.to - before.prices.from) / before.height;
  assert.ok(Math.abs(reopened.prices.from - before.prices.from) <= onePixel);
  assert.ok(Math.abs(reopened.prices.to - before.prices.to) <= onePixel);
}


try {
  const start = (await request('/chart-board')).body;
  const {body: board} = await request('/chart-board', {method: 'PUT', body: {
    requestId: randomUUID(), expectedRevision: start.revision,
    operation: {type: 'addSection', columns: 1, resource: 'usd'},
  }});
  const username = 'workspace_viewer';
  const password = randomBytes(25).toString('base64url');
  await request('/admin/users', {method: 'POST', body: {username, password, name: 'نمایش آزمایشی', roleIds: [], allow: ['gold.chart.read']}});
  const limited = await request('/auth/login', {method: 'POST', cookie: '', body: {username, password}});
  if (capture) await mkdir(capture, {recursive: true});

  const desktop = await chromium.launch({executablePath: chrome});
  try {
    const context = await newContext(desktop, session.cookie, 1440);
    const page = await context.newPage();
    await goto(page, '/');
    assert(await page.getByRole('navigation', {name: 'ناوبری اصلی'}).isVisible());
    assert(await noOverflow(page));

    await page.getByRole('button', {name: 'بازار و معاملات', exact: true}).click();
    assert(await page.getByRole('dialog', {name: 'بازار و معاملات'}).getByRole('link', {name: 'صندوق‌های طلا', exact: true}).isVisible());
    await page.keyboard.press('Escape');
    await page.getByRole('dialog', {name: 'بازار و معاملات'}).waitFor({state: 'hidden'});

    const watch=page.getByRole('complementary',{name:'دیده‌بان بازار'});
    await watch.locator('a[href="/data/gold"]').waitFor();
    await watch.getByRole('button',{name:'افزودن به منتخب‌ها، اونس طلا',exact:true}).click();
    await watch.getByRole('button',{name:'منتخب‌ها',exact:true}).click();
    assert.equal(await watch.locator('li').count(),1);
    await page.getByRole('button',{name:'جمع کردن دیده‌بان'}).click();
    await watch.waitFor({state:'hidden'});
    await page.reload();
    await page.locator('[data-board-ready=true]').waitFor();
    assert.equal(await watch.count(),0);
    await page.locator('.watch-trigger').click();
    await watch.locator('button[aria-pressed=true].symbol-star').waitFor();
    await page.keyboard.press('Control+k');
    await searchInput(page).fill('XAUUSD');
    await search(page).locator('a[href="/data/gold"]').waitFor();
    await searchInput(page).fill('تقویم');
    await search(page).locator('a[href="/calendar"]').waitFor();
    await page.keyboard.press('Escape');
    await page.keyboard.press('/');
    await searchInput(page).fill('جستجوی بدون نتیجه 83945');
    await search(page).getByText('داده‌ای مطابق جست‌وجو پیدا نشد.').waitFor();
    await searchInput(page).fill('USD');
    const exactDollar = search(page).locator('a[href="/data/usd"]');
    await exactDollar.waitFor();
    assert.equal(await search(page).locator('li[data-selected=true] a').getAttribute('href'),'/data/usd');
    await page.keyboard.press('ArrowDown');
    assert.notEqual(await search(page).locator('li[data-selected=true] a').getAttribute('href'),'/data/usd');
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForURL('**/data/usd');
    const detail = page.locator('[data-chart-detail=usd]');
    await detail.locator('[data-sim-chart=main] .native-chart-host[data-ready=true]').waitFor({timeout: 90000});
    await page.waitForFunction(() => document.querySelector('[data-chart-detail=usd] [data-sim-chart=main] .native-chart-host')?.financialChart?.getState().series.some(series =>
      series.semanticRole === 'target' && !series.colorKey && series.data.some(point => Number.isFinite(point.value ?? point.close))
    ));
    assert(await noOverflow(page));
    if (capture) await page.screenshot({path: path.join(capture, 'Chart-desktop.png'), animations: 'disabled'});
    await watch.getByRole('button',{name:'اخیر',exact:true}).click();
    await watch.locator('a[href="/data/usd"]').waitFor();
    await detail.getByRole('link', {name: 'نمودارهای من', exact: true}).click();
    await page.locator('[data-board-ready=true]').waitFor();
    await page.locator('[data-board-chart][data-resource=usd] a[href="/data/usd"]').click();
    await page.waitForURL('**/data/usd');
    assert.deepEqual((await request('/chart-board')).body, board, 'Opening a detail chart must not edit the saved chart board');
    await goto(page, '/calendar');
    await page.getByRole('button',{name:'امروز',exact:true}).click();
    await page.getByLabel('جست‌وجوی رویداد').fill('ناشناخته 7465');
    await page.getByRole('button',{name:'پاک کردن فیلترها'}).click();
    assert.equal(await page.getByLabel('جست‌وجوی رویداد').inputValue(), '');
    assert.equal(await page.locator('.calendar-month button[aria-pressed=true]').count(),1);
    await page.getByRole('button',{name:'نمایش کل ماه'}).click();
    assert(await noOverflow(page));
    await context.close();
  } finally {
    await desktop.close();
  }

  const mobile = await webkit.launch();
  try {
    const context = await newContext(mobile, session.cookie, 390, true);
    const page = await context.newPage();
    await goto(page, '/?section=more');
    await page.locator('.mobile-menu-dialog[open]').getByRole('link', {name: 'پرتفوی آزمایشی', exact: true}).waitFor();
    await page.getByRole('button', {name: 'بستن منوی اصلی', exact: true}).click();
    await goto(page, '/?section=workspace-search');
    await searchInput(page).fill('طلا');
    await search(page).locator('a[href="/data/gold"]').waitFor();
    assert(await noOverflow(page));
    if (capture) await page.screenshot({path: path.join(capture, 'Chart-search-mobile.png'), animations: 'disabled'});
    await page.keyboard.press('Escape');
    await search(page).waitFor({state: 'hidden'});
    await page.setViewportSize({width: 320, height: 740});
    assert(await noOverflow(page));
    await page.locator('.watch-trigger').tap();
    const sheet=page.locator('.watch-dialog[open]');
    await sheet.locator('a[href="/data/usd"]').waitFor();
    assert(await noOverflow(page));
    await sheet.getByRole('button',{name:'بستن دیده‌بان بازار'}).tap();
    await page.locator('.personal-board-header .primary').tap();
    const picker=page.locator('.personal-picker[open]');
    await picker.getByRole('textbox').fill('ناشناخته 7465');
    assert(await picker.locator('button[type=submit]').isDisabled());
    await picker.getByRole('textbox').fill('طلا ۱۸');
    assert.equal(await picker.locator('input[name=resource]:checked').inputValue(),'gold18');
    assert(await picker.evaluate(el=>el.scrollWidth<=el.clientWidth+1),'mobile picker fits horizontally');
    await picker.getByRole('button',{name:'انصراف'}).tap();
    await page.setViewportSize({width: 980, height: 844});
    await goto(page, '/?section=more');
    await page.locator('.mobile-menu-dialog[open]').waitFor();
    await page.setViewportSize({width: 1024, height: 844});
    await page.locator('.mobile-menu-dialog[open]').waitFor({state: 'hidden'});
    assert(await page.getByRole('navigation', {name: 'ناوبری اصلی'}).isVisible());
    assert(await noOverflow(page));
    await context.close();

    const limitedContext = await newContext(mobile, limited.cookie, 390, true);
    const limitedPage = await limitedContext.newPage();
    await goto(limitedPage, '/?section=workspace-search');
    await searchInput(limitedPage).fill('اونس');
    await search(limitedPage).locator('a[href="/data/gold"]').waitFor();
    assert.equal(await search(limitedPage).locator('a[href="/data/usd"]').count(), 0);
    await searchInput(limitedPage).fill('USD');
    await search(limitedPage).getByText('داده‌ای مطابق جست‌وجو پیدا نشد.').waitFor();
    await searchInput(limitedPage).fill('مدیریت کاربران');
    assert.equal(await search(limitedPage).locator('a[href*="view=users"]').count(),0);
    await limitedPage.goto(session.origin + '/data/usd');
    await limitedPage.getByText('داده موجود نیست یا دسترسی آن برای شما فعال نیست', {exact: true}).waitFor();
    assert.equal(await limitedPage.locator('.native-chart-host').count(), 0);
    await goto(limitedPage, '/data/gold');
    await verifyMobileViewport(limitedPage);
    await goto(limitedPage,'/');
    await limitedPage.locator('.start-list button').first().tap();
    const card=limitedPage.locator('[data-board-chart][data-resource=gold]');
    await card.getByRole('button',{name:'گزینه‌های نمودار',exact:true}).tap();
    await limitedPage.getByRole('button',{name:'حذف نمودار',exact:true}).tap();
    await limitedPage.getByRole('dialog',{name:'حذف نمودار'}).getByRole('button',{name:'انصراف'}).tap();
    assert.equal(await card.count(),1);
    assert.equal((await request('/chart-board',{cookie:limited.cookie})).body.sections[0].charts[0].resource,'gold');
    await limitedContext.close();
  } finally {
    await mobile.close();
  }
  console.log('PASS workspace navigation and search in desktop Chromium and mobile WebKit, visible USD data, saved zoom and price scale, preserved chart board and server-side access denial');
} finally {
  await session.stop();
}
