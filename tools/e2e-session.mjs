// Installed-app session persistence + Telegram link screen, against the
// MOCKED backend (tools/mock-backend.mjs). Simulates what an Android
// home-screen launch does: a cold start with an expired access token,
// sometimes before the network is ready.
import { createRequire } from 'node:module';
import { installMock, uiLogin } from './mock-backend.mjs';
const { chromium } = createRequire(import.meta.url)('playwright');
const base = process.argv[2] || 'http://127.0.0.1:8787';
let fail = 0;
const check = (c, m) => { console.log(`${c ? 'ok  ' : 'FAIL'} ${m}`); if (!c) fail++; };
const browser = await chromium.launch();
const expire = (page) => page.evaluate(() => {
  const s = JSON.parse(localStorage.getItem('zh.auth')); s.expires_at = Math.floor(Date.now() / 1000) - 60; localStorage.setItem('zh.auth', JSON.stringify(s));
});
const stored = (page) => page.evaluate(() => !!localStorage.getItem('zh.auth'));

// ---- cold start in standalone mode with an expired token and no network yet
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  await ctx.addInitScript(() => { const mm = window.matchMedia.bind(window); window.matchMedia = (q) => (q.includes('display-mode: standalone') ? { matches: true, media: q, addEventListener() {}, removeEventListener() {} } : mm(q)); });
  const state = await installMock(ctx);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await uiLogin(page, base, '12345678');
  await page.waitForFunction(() => location.hash === '#/staff/home');
  check(await page.evaluate(() => window.matchMedia('(display-mode: standalone)').matches), 'running as an installed (standalone) app');

  // 1) closed + reopened from the icon, token expired, network fine → straight in
  await expire(page);
  await page.goto(`${base}/index.html`, { waitUntil: 'networkidle' }); await page.waitForTimeout(500);
  check(await page.evaluate(() => location.hash.startsWith('#/staff/')), 'reopen with expired token → refreshed silently, no code prompt');
  check((state.refreshes || []).length >= 1, 'refresh token used');

  // 2) reopened while the network is still waking up → NOT signed out
  await expire(page);
  state.refreshMode = 'offline';
  await page.goto(`${base}/index.html`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-page=reconnecting]', { timeout: 8000 });
  check(true, 'network down at launch → "connecting" screen, not the login screen');
  check(await stored(page), 'saved session kept in localStorage while offline');
  check(!(await page.evaluate(() => location.hash)).startsWith('#/login'), 'no redirect to login');
  // network back → continues by itself into the app, no code
  state.refreshMode = null;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForSelector('[data-page=reconnecting] button', { timeout: 40000 }); await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await page.waitForFunction(() => location.hash.startsWith('#/staff/'), null, { timeout: 15000 });
  check(true, 'network back → into the app without the code');

  // 3) app resumed from background (focus) while offline → stays signed in
  await expire(page);
  state.refreshMode = 'offline';
  await page.evaluate(() => window.dispatchEvent(new Event('focus'))); await page.waitForTimeout(1500);
  check(await page.evaluate(() => location.hash.startsWith('#/staff/')) && await stored(page), 'focus while offline → still signed in, session kept');
  state.refreshMode = null;

  // 4) server really ends the session → asked to sign in ONCE, cleanly
  await expire(page);
  state.refreshMode = 'revoked';
  await page.goto(`${base}/index.html`, { waitUntil: 'networkidle' }); await page.waitForTimeout(800);
  check(await page.evaluate(() => location.hash) === '#/login', 'revoked refresh token → login screen');
  check(!(await stored(page)), 'invalid session removed');
  state.refreshMode = null;
  await uiLogin(page, base, '12345678');
  await page.waitForFunction(() => location.hash === '#/staff/home');
  await page.goto(`${base}/index.html`, { waitUntil: 'networkidle' }); await page.waitForTimeout(500);
  check(await page.evaluate(() => location.hash.startsWith('#/staff/')), 'after signing in again the next launch goes straight in');
  check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  await ctx.close();
}

// ---- owner settings: Telegram chat id → employee
{
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
  const state = await installMock(ctx);
  const page = await ctx.newPage();
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await uiLogin(page, base, '87654321');
  await page.waitForFunction(() => location.hash.startsWith('#/owner/'));
  await page.goto(`${base}/index.html#/owner/settings`); await page.waitForSelector('#telegram-links [data-tg-link=new]');
  const card = page.locator('#telegram-links');
  check(/ربط تيليجرام بموظف/.test(await card.textContent()), 'link card shown in settings');
  const row = card.locator('[data-tg-link=new]');
  await row.locator('input').fill('1360140225');
  await row.locator('select').selectOption({ index: 1 });
  await row.locator('button').first().click(); await page.waitForTimeout(400);
  check(/المالك/.test(await card.textContent()), 'owner chat id refused');
  await row.locator('input').fill('12');
  await row.locator('button').first().click(); await page.waitForTimeout(200);
  check(/Chat ID لازم/.test(await card.textContent()), 'malformed chat id refused in the form');
  await card.locator('[data-tg-link=new] input').fill('5550001');
  await card.locator('[data-tg-link=new] button').first().click();
  await page.waitForSelector('#telegram-links [data-tg-link="5550001"]');
  check(state.tgLinks?.length === 1 && state.tgLinks[0].chat_id === '5550001', 'link saved');
  check(Object.keys(state.calls.find((c) => c.body?.action === 'tg_link_save').body.params).sort().join() === 'chat_id,employee_id,old_chat_id', 'only chat id + employee sent');
  await card.locator('[data-tg-link="5550001"] button', { hasText: 'إزالة' }).click();
  await page.locator('dialog[open] button', { hasText: 'إزالة' }).click();
  await page.waitForFunction(() => !document.querySelector('#telegram-links [data-tg-link="5550001"]'));
  check(state.tgLinks.length === 0, 'link removed');
  await page.screenshot({ path: process.env.SHOT || '/dev/null', fullPage: false }).catch(() => {});
  check(errors.length === 0, `no page errors (${errors.join(' | ')})`);
  await ctx.close();
}
await browser.close();
console.log(fail ? `${fail} FAILED` : 'ALL PASSED');
process.exit(fail ? 1 : 0);
