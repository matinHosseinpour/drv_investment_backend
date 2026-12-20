// Exercises actual chat endpoints and app controls using the disposable release preview.
import assert from 'node:assert/strict';
import path from 'node:path';
import {randomBytes, randomUUID} from 'node:crypto';
import {chromium, webkit} from 'playwright';
import {preview} from '../tools/release-preview.mjs';
const backend = path.resolve(import.meta.dirname, '..'),
  front = path.resolve(backend, '../front');
const session = await preview({backend, front, build: !process.argv.includes('--reuse-build')});
const shot = (page, name) =>
  process.env.CHAT_CAPTURE ? page.screenshot({path: path.join(process.env.CHAT_CAPTURE, name + '.png')}) : null;
async function api(url, body, cookie = session.cookie) {
  const r = await fetch(session.origin + '/api' + url, {
    signal: AbortSignal.timeout(15000),
    headers: {Cookie: cookie, Origin: session.origin, 'Content-Type': 'application/json'},
    method: body ? 'POST' : 'GET',
    body: body && JSON.stringify(body),
  });
  assert.ok(r.ok, url + ' ' + r.status);
  return r.json();
}
async function inspect(page, label) {
  await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const m = await page.evaluate(() => {
    const root = document.documentElement;
    const boxes = [
      ...document.querySelectorAll(
        '.workspace>.chat-layout,.chat-header,.chat-composer,.chat-inbox>header,dialog.chat-modal[open],.chat-send,.chat-messages',
      ),
    ]
      .filter((el) => el.offsetHeight)
      .map((el) => {
        const r = el.getBoundingClientRect();
        return [el.className, r.left, r.top, r.right, r.bottom, el.scrollWidth - el.clientWidth];
      });
    return {x: root.scrollWidth - innerWidth, y: root.scrollHeight - innerHeight, boxes, w: innerWidth, h: innerHeight};
  });
  assert.ok(
    m.x <= 1 &&
      m.y <= 1 &&
      m.boxes.every(([, x, y, r, b, overflow]) => x >= -1 && y >= -1 && r <= m.w + 1 && b <= m.h + 1 && overflow <= 2),
    label + ' ' + JSON.stringify(m),
  );
}
async function check(engine, name) {
  console.log('Checking', name);
  const username = 'user_' + randomBytes(6).toString('hex'),
    password = randomBytes(24).toString('base64url');
  await api('/admin/users', {username, password, name: 'بررسی گروه', roleIds: ['chat-member'], allow: ['usd.chart.read']});
  const {users} = await api('/chat/directory?q=' + username);
  const title = 'گروه تحلیل ' + name;
  const {id} = await api('/chat/groups', {title, memberIds: [users[0].id], chartKey: 'usd'});
  const auth = await fetch(session.origin + '/api/auth/login', {
    method: 'POST',
    headers: {Origin: session.origin, 'Content-Type': 'application/json'},
    body: JSON.stringify({username, password}),
  });
  const cookie = auth.headers.get('set-cookie').split(';')[0];
  for (let i = 0; i < 54; i++)
    await api(
      '/chat/threads/' + id + '/messages',
      {text: i === 52 ? 'A'.repeat(3900) : 'خبر امروز ' + i, clientId: randomUUID()},
      cookie,
    );
  const browser = await engine.launch(
    engine === chromium
      ? {
          executablePath:
            process.env.BROWSER_EXECUTABLE_PATH || '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
          args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'],
        }
      : {},
  );
  let page;
  try {
    const c = await browser.newContext({
      viewport: {width: 390, height: 844},
      isMobile: true,
      hasTouch: true,
      locale: 'fa-IR',
      serviceWorkers: 'block',
      reducedMotion: 'reduce',
      timezoneId: 'Asia/Tehran',
      colorScheme: name === 'webkit' ? 'dark' : 'light',
    });
    const i = session.cookie.indexOf('=');
    await c.addCookies([
      {name: session.cookie.slice(0, i), value: session.cookie.slice(i + 1), url: session.origin, httpOnly: true},
    ]);
    page = await c.newPage();
    page.setDefaultTimeout(10500);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    const button = (n) => page.getByRole('button', {name: n, exact: true});
    await page.goto(session.origin + '/?view=chat', {waitUntil: 'domcontentloaded'});
    await page.locator('.app-splash').waitFor({state: 'hidden', timeout: 45000});
    const row = page.locator('.chat-thread').filter({hasText: title});
    await row.waitFor();
    await inspect(page, 'inbox');
    const touch = engine === chromium ? await c.newCDPSession(page) : null;
    async function gesture(el, dx, dy, delay = 0) {
      const p = await el.boundingBox();
      assert(p);
      const send = (type, m = 0) =>
        touch.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: type === 'touchEnd' ? [] : [{x: p.x + p.width / 2 + dx * m, y: p.y + p.height / 2 + dy * m}],
        });
      await send('touchStart');
      if (delay) await page.waitForTimeout(delay);
      if (dx || dy) for (const m of [0.15, 0.3, 0.5, 0.75, 1]) await send('touchMove', m);
      await send('touchEnd');
    }
    if (touch) await gesture(row, 100, 0);
    else await row.click({button: 'right'});
    await button('افزودن به علاقه‌مندی‌ها').click();
    await row.locator('b svg').waitFor();
    await button('علاقه‌مندی‌ها').click();
    await row.click();
    const input = page.getByLabel('متن پیام', {exact: true}),
      last = page.locator('.chat-bubble.chat-other').filter({hasText: 'خبر امروز 53'});
    await input.waitFor();
    await last.waitFor();
    await input.fill('این متن پیش‌نویس شخصی من است');
    await button('فهرست گفت‌وگوها').click();
    await row.getByText('پیش‌نویس', {exact: false}).first().waitFor();
    await row.click();
    await input.waitFor();
    assert.equal(await input.inputValue(), 'این متن پیش‌نویس شخصی من است');
    await input.fill('');
    if (touch) {
      await input.blur();
      await page.waitForTimeout(820);
      await last.locator('p').tap();
      await last.locator('p').tap();
    } else await last.locator('p').dblclick();
    await page.locator('.chat-reaction-picker').getByText('❤️', {exact: true}).click();
    await last.locator('.chat-reactions').waitFor();
    if (touch) {
      // On release the synthetic click can land on a dialog action under the finger.
      await page.waitForTimeout(500);
      await gesture(last.locator('p'), 0, 0, 660);
      await page.waitForTimeout(350);
      assert.equal(await last.count(), 1);
      assert.ok(await button('سنجاق پیام').isVisible());
    } else {
      const pos = await last.locator('p').boundingBox();
      await page.mouse.move(pos.x + pos.width / 2, pos.y + pos.height / 2);
      await page.mouse.down();
      await page.waitForTimeout(600);
      await page.mouse.up();
    }
    await button('سنجاق پیام').click();
    await button('7 روز').click();
    await page.locator('.chat-pinned-message').waitFor();
    if (touch) {
      await gesture(last.locator('p'), 78, 0);
    } else {
      await last.locator('.chat-message-menu').click();
      await button('پاسخ').click();
    }
    await page.locator('.chat-compose-context').waitFor();
    await input.fill('خط اول\nخط دوم\n'.repeat(6));
    await button('ایموجی').click();
    for (const [w, h] of [
      [280, 653],
      [360, 640],
      [412, 915],
      [600, 400],
      [667, 375],
      [768, 1024],
      [912, 1368],
      [950, 470],
      [951, 470],
      [1280, 720],
      [1920, 1080],
      [320, 568],
      [844, 390],
      [1024, 500],
      [1440, 820],
      [390, 844],
    ]) {
      await page.setViewportSize({width: w, height: h});
      await page.waitForTimeout(190);
      await inspect(page, name + '-' + w);
      await shot(page, name + '-' + w);
    }
    await button('ایموجی').click();
    await input.fill('پاسخ آزمایشی');
    await button('ارسال پیام').click();
    await page.locator('.chat-reply-quote').waitFor();
    await button('افزودن پیوست').click();
    await button('نظرسنجی').click();
    await page.getByLabel('پرسش').fill('زمان بررسی نمودار؟');
    await page.getByLabel('گزینه 1').fill('صبح');
    await page.getByLabel('گزینه 2').fill('عصر');
    await inspect(page, 'poll');
    await button('ارسال نظرسنجی').click();
    await page.locator('.chat-ballot button').filter({hasText: 'صبح'}).click();
    await page.locator('.chat-ballot button[aria-pressed=true]').waitFor();
    await shot(page, 'poll-' + name);
    const file = {
      name: 'chart.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6vRkAAAAASUVORK5CYII=',
        'base64',
      ),
    };
    await page
      .locator('.chat-composer')
      .locator('..')
      .locator('[type=file]')
      .setInputFiles([file, {...file, name: 'plot.png'}]);
    await page.locator('.chat-file-preview img').first().waitFor();
    await button('ارسال پیام').click();
    await page.locator('.chat-image').first().click();
    await button('رسانهٔ بعدی').click();
    await button('بزرگ‌نمایی تصویر').click();
    await inspect(page, 'photo');
    await button('بستن تصویر گزارش').click();
    await button('جست‌وجوی پیام‌ها').click();
    await button('رسانه').click();
    await page.locator('.chat-locate').first().waitFor();
    await inspect(page, 'media');
    await button('بستن جست‌وجو').click();
    await last.waitFor();
    await page.waitForFunction(() => {
      const el = document.querySelector('.chat-messages');
      return (
        !!el?.querySelector('.chat-load-older') &&
        el.scrollHeight > el.clientHeight &&
        el.scrollHeight - el.scrollTop - el.clientHeight < 5
      );
    });
    await page.locator('.chat-messages').evaluate((el) => {
      el.scrollTop = 70;
      el.dispatchEvent(new Event('scroll'));
    });
    await button('رفتن به آخرین پیام').click();
    if (engine === chromium) {
      await button('ضبط ویس').click();
      await button('مکث ضبط').click();
      await button('ادامهٔ ضبط').click();
      await page.waitForTimeout(600);
      await button('پایان ضبط ویس').click();
      await page.locator('.chat-voice-preview').waitFor();
      await button('حذف ویس').click();
      const mic = button('ضبط ویس');
      await mic.waitFor();
      await gesture(mic, 110, 0, 780);
      await mic.waitFor();
      assert.equal(await page.locator('.chat-voice-preview').count(), 0);
      await gesture(mic, 0, -89, 780);
      await button('مکث ضبط').waitFor();
      await button('لغو ضبط ویس').click();
      await mic.waitFor();
      await gesture(mic, 0, 0, 1050);
      await page.locator('.chat-voice-player').waitFor();
      await inspect(page, 'voice');
      await button('افزودن پیوست').click();
      const chooser = page.waitForEvent('filechooser');
      await button('دوربین').click();
      const picker = await chooser;
      assert.equal(await picker.element().getAttribute('capture'), 'environment');
      await picker.setFiles([]);
    }
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      name,
      'single viewport, favorites, drafts, gestures, pin, reply, poll, vote, photo gallery and media search',
    );
  } catch (e) {
    if (page) await shot(page, 'error-' + name);
    throw e;
  } finally {
    await page?.context().close();
    await browser.close();
  }
}
try {
  await api('/chat/threads', {});
  for (const engine of process.env.CHAT_BROWSER ? [{chromium, webkit}[process.env.CHAT_BROWSER]] : [webkit, chromium])
    await check(engine, engine === chromium ? 'chromium' : 'webkit');
} finally {
  await session.stop();
}
