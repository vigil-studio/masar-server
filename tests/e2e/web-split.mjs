/**
 * اختبار متصفح للواجهة العامة بوضعين:
 *  1) demo: البناء المنشور نفسه (بلا API).
 *  2) api : بناء مؤقت متصل بخادم مسار محليًا (قاعدة اختبار جديدة، منفذ 3102) للتحقق من الدخول والصلاحيات والاعتماد عبر API و CORS.
 * الجوال محاكاة (390×844 لمس) وليس جهازًا حقيقيًا. يحتاج Microsoft Edge أو Chrome مثبتًا.
 * التشغيل من مجلد الخادم: node tests/e2e/web-split.mjs  (يعيد بناء dist الواجهة في وضع العرض في النهاية)
 * هذا الملف في المستودع الخاص لأنه يستخدم كلمات مرور الاختبار الثابتة.
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';

const SERVER_DIR = process.cwd();
const WEB_DIR = path.resolve(process.env.MASAR_WEB_DIR ?? '../masar-web');
const WEB_PORT = 4791;
const WEB = `http://localhost:${WEB_PORT}`;
const API_PORT = 3102;
const results = [];
const errors = [];
const assert = (c, m) => { if (!c) throw new Error(m); };
async function step(name, fn) {
  try { const d = await fn(); results.push({ name, ok: true, detail: d }); console.log(`✓ ${name}${d ? ` — ${d}` : ''}`); }
  catch (e) { results.push({ name, ok: false, detail: e.message.split('\n')[0] }); console.log(`✗ ${name} — ${e.message.split('\n')[0]}`); }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(url) { for (let i = 0; i < 90; i++) { try { if ((await fetch(url)).status < 500) return; } catch {} await sleep(1000); } throw new Error('timeout ' + url); }
function serveDist() { const p = spawn(process.execPath, ['scripts/serve.mjs', String(WEB_PORT)], { stdio: 'pipe', cwd: WEB_DIR }); return p; }
async function launch() { for (const channel of ['msedge', 'chrome']) { try { return await chromium.launch({ channel }); } catch {} } throw new Error('No Edge/Chrome found'); }
async function page(b, { mobile = false, lang = 'ar' } = {}) {
  const ctx = await b.newContext(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 } : { viewport: { width: 1366, height: 860 } });
  await ctx.addInitScript((l) => localStorage.setItem('masar-lang', l), lang);
  const p = await ctx.newPage();
  p.on('console', (m) => { if (m.type() === 'error') errors.push(`${p.url()} :: ${m.text().slice(0, 200)}`); });
  p.on('pageerror', (e) => errors.push(`${p.url()} :: ${e.message}`));
  return p;
}
const overflow = (p) => p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

mkdirSync('test-results/web', { recursive: true });
const b = await launch();
let web, api;
try {
  /* ---------- 1) وضع العرض ---------- */
  execSync('npm run build', { cwd: WEB_DIR, stdio: 'pipe', env: { ...process.env, MASAR_API_BASE: '', MASAR_PUBLISH: '1' } });
  web = serveDist(); await waitFor(WEB);
  const p = await page(b);
  await step('demo: login page shows demo label and role choices, no password field', async () => {
    await p.goto(WEB);
    await p.getByRole('button', { name: /المالك/ }).waitFor();
    const txt = await p.locator('body').innerText();
    assert(txt.includes('نسخة تجريبية') && txt.includes('بيانات مصطنعة'), 'demo label missing');
    assert((await p.locator('input[type=password]').count()) === 0, 'password field in demo');
    assert((await p.getAttribute('html', 'dir')) === 'rtl', 'not rtl');
    await p.screenshot({ path: 'test-results/web/demo-login-ar.png' });
  });
  await step('demo owner: dashboard, car 12 in November = 3.00 SAR per order', async () => {
    await p.getByRole('button', { name: /المالك/ }).click();
    await p.waitForURL(/#\/dashboard/);
    assert((await p.locator('.demo-tag').first().innerText()).includes('بيانات مصطنعة'), 'demo tag');
    await p.locator('.kpi').first().waitFor(); // الرابط يتغير قبل رسم الصفحة
    assert((await p.locator('.kpi').count()) === 4, '4 KPIs on home');
    await p.getByRole('button', { name: /نوفمبر/ }).click(); await sleep(300);
    await p.locator('.bar-link[href="#/vehicles"]').click();
    await p.locator('.vrow:has(.v-num:text-is("12")) .v-id').click();
    await p.locator('.drawer a', { hasText: 'الملف الكامل' }).click();
    await p.waitForURL(/#\/vehicles\/\d+/);
    const t = await p.getByTestId('per-order').innerText();
    assert(t.includes('3.00') && t.includes('1,200.00') && t.includes('400'), t);
    assert(await overflow(p) <= 1, 'overflow');
    await p.screenshot({ path: 'test-results/web/demo-vehicle12-ar.png', fullPage: true });
    return t.replace(/\s+/g, ' ');
  });
  await step('demo owner: approvals visible but buttons disabled (server not connected)', async () => {
    await p.goto(WEB + '/#/approvals');
    await p.locator('.ap-item').first().waitFor();
    const n = await p.locator('.ap-item').count();
    assert((await p.locator('.decide .btn.primary[aria-disabled=true]').count()) === 1, 'approve not marked unavailable in demo');
    await p.locator('.decide .btn.primary').click({ force: true });
    await p.locator('.toast').waitFor();
    assert((await p.locator('.ap-item').count()) === n, 'item vanished as if saved');
    return `${n} pending items, all actions disabled`;
  });
  await step('demo ops: approvals forbidden, dashboard works (English, LTR)', async () => {
    const o = await page(b, { lang: 'en' });
    await o.goto(WEB);
    await o.getByRole('button', { name: /Operations/ }).click();
    await o.waitForURL(/#\/dashboard/);
    assert((await o.getAttribute('html', 'dir')) === 'ltr', 'not ltr');
    assert((await o.locator('nav a[href="#/approvals"]').count()) === 0, 'approvals link for ops');
    await o.goto(WEB + '/#/approvals'); await o.locator('.xt tbody tr').first().waitFor();
    assert((await o.locator('.ap-item').count()) === 0, 'pending approvals shown to ops');
    await o.screenshot({ path: 'test-results/web/demo-ops-en.png' });
  });
  await step('demo driver (mobile emulated): own car only, staff pages redirect, no overflow', async () => {
    const d = await page(b, { mobile: true });
    await d.goto(WEB);
    await d.getByRole('button', { name: /المندوب/ }).click();
    await d.waitForURL(/#\/driver/);
    assert((await d.getByTestId('my-car').innerText()).trim() === '12', 'car');
    await d.goto(WEB + '/#/dashboard'); await sleep(400);
    assert(d.url().endsWith('#/driver'), 'driver reached dashboard: ' + d.url());
    assert(await overflow(d) <= 1, 'overflow');
    await d.screenshot({ path: 'test-results/web/demo-driver-mobile.png', fullPage: true });
  });
  await step('demo owner (mobile emulated, English): no horizontal overflow', async () => {
    const m = await page(b, { mobile: true, lang: 'en' });
    await m.goto(WEB); await m.getByRole('button', { name: /Owner/ }).click(); await m.waitForURL(/#\/dashboard/);
    assert(await overflow(m) <= 1, 'dashboard overflow');
    await m.goto(WEB + '/#/approvals'); await m.locator('.ap-item').first().waitFor();
    assert(await overflow(m) <= 1, 'approvals overflow');
    await m.screenshot({ path: 'test-results/web/demo-owner-mobile-en.png', fullPage: true });
  });
  await step('published build: no localhost / LAN address, CSP connect-src self only', async () => {
    const cfg = await (await fetch(WEB + '/config.js')).text();
    const html = await (await fetch(WEB + '/index.html')).text();
    assert(cfg.includes('"apiBase":""'), cfg);
    assert(!/localhost|127\.0\.0\.1|192\.168\./.test(cfg + html), 'local address leaked');
    assert(html.includes("connect-src 'self'"), 'csp');
  });
  web.kill(); web = null;

  /* ---------- 2) وضع API محليًا ---------- */
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const DB = `file:../.tmp/web-e2e/${stamp}.db`;
  mkdirSync(path.join(SERVER_DIR, '.tmp/web-e2e'), { recursive: true });
  execSync(`npx tsx --conditions=react-server scripts/prepare-test-db.ts ${DB}`, { cwd: SERVER_DIR, stdio: 'pipe' });
  api = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(API_PORT)], {
    cwd: SERVER_DIR, stdio: 'pipe',
    env: { ...process.env, DATABASE_URL: DB, CORS_ORIGINS: WEB, STORAGE_DIR: `./.tmp/web-e2e/storage-${stamp}`, NODE_ENV: 'production', SESSION_SECRET: 'web-e2e-only-secret-web-e2e-only-secret-123' },
  });
  await waitFor(`http://localhost:${API_PORT}/login`);
  execSync('npm run build', { cwd: WEB_DIR, stdio: 'pipe', env: { ...process.env, MASAR_API_BASE: `http://localhost:${API_PORT}`, MASAR_PUBLISH: '' } });
  web = serveDist(); await waitFor(WEB);
  const login = async (pg, phone, pw) => {
    await pg.goto(WEB);
    await pg.fill('input[name=phone]', phone); await pg.fill('input[name=password]', pw);
    await pg.click('form button[type=submit]');
  };
  await step('api: wrong password rejected by server', async () => {
    const x = await page(b);
    await login(x, '0500000001', 'wrong-password-1');
    await x.locator('[role=alert]').waitFor();
    return await x.locator('[role=alert]').innerText();
  });
  await step('api owner: login over CORS with bearer token, car 12 Nov = 3.00, approve on server', async () => {
    const o = await page(b);
    await login(o, '0500000001', 'Test-owner-1234');
    await o.waitForURL(/#\/dashboard/);
    const cookies = await o.context().cookies(`http://localhost:${API_PORT}`);
    assert(cookies.length === 0, 'API set cookies');
    await o.fill('input[type=date] >> nth=0', '2026-11-01'); await o.fill('input[type=date] >> nth=1', '2026-11-30');
    await o.getByRole('button', { name: 'تطبيق' }).first().click(); await sleep(600);
    await o.goto(WEB + '/#/vehicles');
    await o.locator('.vrow:has(.v-num:text-is("12")) .v-id').click();
    await o.locator('.drawer a', { hasText: 'الملف الكامل' }).click();
    const t = await o.getByTestId('per-order').innerText();
    assert(t.includes('3.00') && t.includes('400'), t);
    await o.goto(WEB + '/#/approvals');
    await o.locator('.ap-item').first().waitFor();
    const before = await o.locator('.ap-item').count();
    const plain = o.locator('.ap-item:not(:has(.warn-t))').first();
    await plain.click();
    await o.locator('.ap-card .decide .btn.primary').click();
    await o.waitForFunction((n) => document.querySelectorAll('.ap-item').length === n - 1, before, { timeout: 15000 });
    await o.screenshot({ path: 'test-results/web/api-owner-approved.png' });
  });
  await step('api ops: approvals refused by server (403), even calling the API directly', async () => {
    const o = await page(b, { lang: 'en' });
    await login(o, '0500000002', 'Test-ops-1234');
    await o.waitForURL(/#\/dashboard/);
    await o.goto(WEB + '/#/approvals'); await o.locator('.xt tbody tr').first().waitFor();
    assert((await o.locator('.ap-item').count()) === 0, 'pending approvals shown to ops');
    const status = await o.evaluate(async (base) => {
      const tok = sessionStorage.getItem('masar-token');
      const r = await fetch(base + '/api/v1/approvals/expenses/1', { method: 'POST', headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: '{"decision":"approve"}' });
      return r.status;
    }, `http://localhost:${API_PORT}`);
    assert(status === 403, 'direct POST status ' + status);
    return 'UI redirects ops away; direct POST → 403';
  });
  await step('api driver: own car only; staff endpoints refused', async () => {
    const d = await page(b, { mobile: true });
    await login(d, '0500000011', 'Test-D-1012-1234');
    await d.waitForURL(/#\/driver/);
    assert((await d.getByTestId('my-car').innerText()).trim() === '12', 'car');
    const st = await d.evaluate(async (base) => (await fetch(base + '/api/v1/dashboard', { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('masar-token') } })).status, `http://localhost:${API_PORT}`);
    assert(st === 403, 'dashboard ' + st);
  });
  await step('api driver → ops: accident with a photo reaches ops, file opens with the token only, status and document upload saved', async () => {
    const png = { name: 'a.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') };
    const d = await page(b, { mobile: true }); await login(d, '0500000011', 'Test-D-1012-1234'); await d.waitForURL(/#\/driver/);
    await d.goto(WEB + '/#/driver/accidents/new'); await d.locator('#na-pl').fill('مواقف تجريبية'); await d.locator('#na-de').fill('احتكاك خفيف، اختبار آلي'); await d.setInputFiles('#na-f', png);
    await d.locator('.report-form button[type=submit]').click(); await d.waitForURL(/#\/driver\/accidents\/\d+/); const id = d.url().split('/').pop();
    await d.locator('.files .link').waitFor(); const [dl] = await Promise.all([d.waitForEvent('download'), d.locator('.files .link').click()]); assert(dl.suggestedFilename() === 'a.png', 'download');
    const o = await page(b, { lang: 'en' }); await login(o, '0500000002', 'Test-ops-1234'); await o.waitForURL(/#\/dashboard/);
    await o.goto(WEB + '/#/accidents/' + id); await o.locator('#ac-st').selectOption('REVIEW'); await o.locator('#ac-note').fill('internal note'); await o.locator('.fo-form button').first().click(); await o.locator('.phead .state', { hasText: 'Under review' }).waitFor();
    await d.reload(); await d.locator('.tl li').nth(1).waitFor(); assert(!(await d.locator('main').innerText()).includes('internal note'), 'driver sees the internal note');
    const v = await o.evaluate(async (base) => (await (await fetch(base + '/api/v1/documents?status=MISSING', { headers: { Authorization: 'Bearer ' + sessionStorage.getItem('masar-token') } })).json()).items[0], `http://localhost:${API_PORT}`);
    await o.goto(`${WEB}/#/vehicles/${v.vehicleId}?tab=documents`); const card = o.locator(`[data-doc=${v.type}]`); await card.locator('summary').last().click(); await card.locator('input[type=file]').setInputFiles(png); await card.locator('input[name=expiryDate]').fill('1449-05-20'); await card.locator('select[name=expiryCalendar]').selectOption('HIJRI'); await card.locator('.fo-form button').click();
    await o.locator(`[data-doc=${v.type}]`, { hasText: '1449-05-20' }).waitFor();
    const calls = []; o.on('request', (r) => { if (/api\/v1\/vehicles/.test(r.url()) && r.method() === 'GET') calls.push(r.url()); }); await o.reload(); await o.goto(WEB + '/#/contracts'); await o.locator('.row.ct').first().waitFor(); assert(calls.filter((u) => /vehicles\/\d+\?/.test(u)).length <= 1, 'one request per car: ' + calls.length);
    return `accident ${id}`;
  });
  await step('api: CORS blocks a page from another origin', async () => {
    const st = await fetch(`http://localhost:${API_PORT}/api/v1/auth/login`, { method: 'OPTIONS', headers: { Origin: 'https://evil.example', 'Access-Control-Request-Method': 'POST' } });
    assert(st.status === 403, 'preflight ' + st.status);
  });
  await step('no console errors (demo + api runs; expected 4xx resource logs excluded)', async () => {
    const real = errors.filter((e) => !/status of (400|401|403)/.test(e));
    assert(real.length === 0, real.slice(0, 3).join(' | '));
  });
} finally {
  await b.close();
  web?.kill(); api?.kill();
  execSync('npm run build', { cwd: WEB_DIR, stdio: 'pipe', env: { ...process.env, MASAR_API_BASE: '', MASAR_PUBLISH: '1' } });
}
const passed = results.filter((r) => r.ok).length;
writeFileSync('test-results/web/results.json', JSON.stringify({ at: new Date().toISOString(), passed, total: results.length, results, note: 'Mobile = emulated viewport, not a physical device. API mode tested locally only.' }, null, 2));
console.log(`\n${passed}/${results.length} passed (dist rebuilt in demo mode)`);
process.exit(passed === results.length ? 0 : 1);
