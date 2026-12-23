/**
 * اختبار متصفح لشركة نظيفة من الصفر: الأمر company:init، ثم أول دخول، ثم صفحات فارغة بلا أخطاء، ثم استيراد السيارات والمناديب والعهد.
 * قاعدة مستقلة ومنفذ 3105. التشغيل: npm run build ثم npm run test:e2e:clean
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { launch, overflowX } from './lib';
import type { Page } from 'playwright-core';

const PORT = 3105, BASE = `http://localhost:${PORT}`, OUT = path.resolve('test-results/screens'), stamp = new Date().toISOString().replace(/[:.]/g, '-');
const DB = `file:${path.resolve('.tmp/e2e', `clean-${stamp}.db`).replace(/\\/g, '/')}`, NEW_PASS = 'Clean-e2e-1234';
const env = { ...process.env, DATABASE_URL: DB, STORAGE_DIR: `./.tmp/e2e/storage-clean-${stamp}`, SESSION_SECRET: 'e2e-clean-secret-e2e-clean-secret-0001' };
let pass = 0, fail = 0;
async function step(name: string, fn: () => Promise<string | void>) {
  try { const d = await fn(); pass++; console.log(`✓ ${name}${d ? ` — ${d}` : ''}`); } catch (e) { fail++; console.log(`✗ ${name} — ${e instanceof Error ? e.message.slice(0, 400) : e}`); }
}
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m); }

(async () => {
  mkdirSync('.tmp/e2e', { recursive: true }); mkdirSync(OUT, { recursive: true });
  const deploy = spawnSync('npx prisma migrate deploy', { shell: true, env }); assert(deploy.status === 0, 'migrate');
  const init = () => spawnSync(process.execPath, ['node_modules/tsx/dist/cli.mjs', '--conditions=react-server', 'scripts/company-init.ts', '--name=شركة اختبار نظيفة', '--name-en=Clean test company', '--owner=مالك اختبار', '--phone=0500000900'], { env, encoding: 'utf8' });
  const first = init(), temp = /مؤقتة[^:]*: (\S+)/.exec(first.stdout)?.[1];
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env: { ...env, NODE_ENV: 'production' } });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 500)); }
  const b = await launch(), errors: string[] = [];
  const open = async (lang: 'ar' | 'en', mobile = false) => {
    const ctx = await b.newContext({ ...(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } }), acceptDownloads: true });
    await ctx.addCookies([{ name: 'masar_lang', value: lang, url: BASE }]);
    const p = await ctx.newPage();
    p.on('console', (m) => { if (m.type() === 'error' && !/tile\.openstreetmap|ERR_INTERNET|net::ERR/.test(m.text())) errors.push(`${p.url()} :: ${m.text().slice(0, 200)}`); });
    p.on('pageerror', (e) => errors.push(`${p.url()} :: ${e.message.slice(0, 200)}`));
    return p;
  };
  const signIn = async (p: Page, phone: string, password: string) => {
    await p.goto(`${BASE}/login`); await p.fill('input[name=phone]', phone); await p.fill('input[name=password]', password);
    await Promise.all([p.waitForURL((u) => !u.pathname.startsWith('/login') && u.pathname !== '/'), p.click('form:has(input[name=password]) button[type=submit]')]);
  };
  const change = async (p: Page, old: string, next: string) => {
    const f = p.locator('input[type=password]'), n = await f.count(); assert(n >= 2, `password fields ${n}`);
    if (n === 3) await f.nth(0).fill(old);
    await f.nth(n - 2).fill(next); await f.nth(n - 1).fill(next);
    await Promise.all([p.waitForURL((u) => !u.pathname.includes('change-password')), p.locator('form:has(input[type=password]) button[type=submit]').click()]);
  };
  const fits = async (p: Page, n: string) => { const o = await overflowX(p); assert(o <= 1, `${n}: overflow ${o}px`); };
  const load = async (p: Page, kind: string, rows: string[], expect: string) => {
    await p.goto(`${BASE}/import`); await p.selectOption('select[name=kind]', kind);
    await p.setInputFiles('input[name=file]', { name: `${kind}.csv`, mimeType: 'text/csv', buffer: Buffer.from(rows.join('\n')) });
    await Promise.all([p.waitForURL(/\/import\/\d+/), p.locator('form:has(input[name=file]) button[type=submit]').click()]);
    const k = (await p.locator('.kpi .value').allInnerTexts()).map((x) => x.trim()).join('/'); assert(k === expect, `${kind}: ${k} != ${expect}`);
  };
  const commit = async (p: Page) => {
    const box = p.locator('input[name=acceptRejected]'); if (await box.count()) await box.check();
    await p.locator('form:has(input[name=id]) button.primary').click(); await p.locator('a.btn.primary').waitFor();
  };
  try {
    await step('الأمر ينشئ شركة ومالكًا فقط، ويرفض التكرار', async () => {
      assert(first.status === 0 && temp, `init ${first.status} ${first.stderr.slice(0, 200)}`);
      const again = init(); assert(again.status === 1 && again.stderr.includes('ليست فارغة'), 'second init');
      assert((await db.user.count()) === 1 && (await db.vehicle.count()) === 0 && !(await db.company.findFirstOrThrow()).isDemo, 'clean');
    });
    const p = await open('ar');
    await step('أول دخول يفرض تغيير كلمة المرور قبل أي صفحة', async () => {
      await signIn(p, '0500000900', temp!); assert(p.url().includes('change-password'), p.url());
      await p.goto(`${BASE}/vehicles`); assert(p.url().includes('change-password'), 'not forced');
      await change(p, temp!, NEW_PASS);
    });
    await step('كل الصفحات تعمل وهي فارغة، بلا وسم تجريبي', async () => {
      const pages = ['/dashboard', '/tasks', '/vehicles', '/custody', '/map', '/documents', '/contracts', '/issues', '/accidents', '/approvals', '/expenses', '/fuel', '/reports', '/reports?type=accidents', '/compare', '/orders', '/users', '/users?tab=roles', '/settings', '/activity', '/notifications', '/integrations', '/import'];
      for (const u of pages) { const r = await p.goto(BASE + u); assert(r?.status() === 200, `${u} ${r?.status()}`); await fits(p, u); }
      assert(!(await p.content()).includes('بيانات مصطنعة'), 'demo tag');
      for (const t of ['costs', 'accidents', 'documents']) assert((await p.context().request.get(`${BASE}/api/export?type=${t}&format=xlsx`)).status() === 200, `export ${t}`);
      return `${pages.length} صفحة`;
    });
    await step('استيراد السيارات: معاينة، ورفض صف خاطئ، ثم إعادة الملف بلا تكرار', async () => {
      const rows = ['code,plate,make,model,year,ownership,notes', '201,CLN 201,سيدان,صغيرة,2024,مؤجرة,', '202,CLN 202,سيدان,صغيرة,2024,owned,', '203,CLN 203,سيدان,صغيرة,1700,owned,'];
      await load(p, 'VEHICLES', rows, '3/2/0/1'); assert((await db.vehicle.count()) === 0, 'saved before commit'); await fits(p, 'preview');
      await p.screenshot({ path: path.join(OUT, 'clean-import-preview-ar.png'), fullPage: true });
      await commit(p); assert((await db.vehicle.count()) === 2, 'vehicles');
      await load(p, 'VEHICLES', rows, '3/0/2/1'); assert((await p.locator('button.primary').count()) === 0, 'commit offered with nothing new');
    });
    let code = '';
    await step('استيراد المناديب ثم إصدار كلمات المرور مرة واحدة', async () => {
      await load(p, 'DRIVERS', ['driver_code,name,phone', 'CL-1,مندوب نظيف أول,0562000001', 'CL-2,مندوب نظيف ثان,0562000002'], '2/2/0/0'); await commit(p);
      await p.goto(`${BASE}/import`); await p.locator('#passwords button[type=submit]').click();
      const t = p.getByTestId('passwords'); await t.waitFor(); assert((await t.locator('tbody tr').count()) === 2, 'rows'); code = (await t.locator('tbody tr').first().locator('code').innerText()).trim();
      const [d] = await Promise.all([p.waitForEvent('download'), t.locator('button').click()]); assert(d.suggestedFilename().endsWith('.csv'), 'download');
      await fits(p, 'passwords'); await p.goto(`${BASE}/import`); assert((await p.getByTestId('passwords').count()) === 0 && !(await p.content()).includes(code), 'shown twice');
    });
    await step('استيراد العهد: سابقة وقائمة', async () => {
      await load(p, 'CUSTODY', ['vehicle_code,driver_code,start,end,start_odometer,end_odometer,notes', '201,CL-1,2026-10-01 08:00,2026-10-31 17:00,100,2000,', '201,CL-2,2026-11-01 08:00,2026-11-30 17:00,2000,3500,', '202,CL-1,2026-11-01 08:00,,50,,'], '3/3/0/0'); await commit(p);
      assert((await db.custody.count({ where: { status: 'ACTIVE' } })) === 1 && (await db.custody.count({ where: { status: 'CLOSED' } })) === 2, 'custody');
      for (const v of await db.vehicle.findMany()) assert((await p.goto(`${BASE}/vehicles/${v.id}`))?.status() === 200, 'vehicle page');
    });
    await step('المندوب المستورد يدخل من الجوال، ويغيّر كلمته، ويرى سيارته، ولا يصل للاستيراد', async () => {
      const m = await open('ar', true); await signIn(m, '0562000001', code); await change(m, code, 'Driver-e2e-1234'); await m.goto(`${BASE}/driver`);
      assert((await m.locator('body').innerText()).includes('202'), 'car'); await fits(m, 'driver');
      const get = async (u: string) => (await m.context().request.get(BASE + u, { maxRedirects: 0 })).status();
      assert([303, 307, 404].includes(await get('/import')), 'import page'); assert((await get('/api/import/template?kind=VEHICLES')) === 403, 'template');
    });
    await step('صف طلبات مرفوض: التكلفة ناقصة لسيارته وحدها، ثم يُغلق بسبب ويظهر ملاحظة', async () => {
      const q = '?from=2026-11-01&to=2026-11-30', ids = await db.vehicle.findMany({ orderBy: { code: 'asc' } }), text = async (i: number) => { await p.goto(`${BASE}/vehicles/${ids[i].id}${q}`); return p.locator('body').innerText(); };
      await p.goto(`${BASE}/orders`); await p.fill('input[name=sourceName]', 'مصدر اختبار'); await p.fill('input[name=periodStart]', '2026-11-01'); await p.fill('input[name=periodEnd]', '2026-11-30');
      await p.setInputFiles('input[name=file]', { name: 'o.csv', mimeType: 'text/csv', buffer: Buffer.from('row_type,order_id,order_datetime,date,driver_code,orders_count\ndaily,,,2026-11-10,CL-1,5\ndaily,,,2026-11-10,CL-2,7\ndaily,,,2026-11-11,CL-2,خطأ\n') });
      await Promise.all([p.waitForURL(/\/orders\/\d+/), p.locator('form:has(input[name=file]) button[type=submit]').click()]);
      await p.check('input[name=acceptRejected]'); await p.locator('button', { hasText: 'اعتماد واستيراد' }).click();
      const card = p.getByTestId('close-rejected'); await card.waitFor(); const url = p.url();
      assert((await text(0)).includes('بيانات الطلبات ناقصة') && !(await text(1)).includes('بيانات الطلبات ناقصة'), 'wrong vehicle affected');
      await p.goto(url); await card.locator('input[name=reason]').fill('روجع مع المصدر'); await card.locator('button').click(); await card.getByText('روجع مع المصدر').waitFor(); assert((await card.locator('button').count()) === 0, 'still open'); await fits(p, 'closed');
      const t0 = await text(0); assert(!t0.includes('بيانات الطلبات ناقصة') && t0.includes('أُغلقت يدويًا'), 'note missing');
    });
    await step('EN and mobile: import pages fit', async () => {
      const m = await open('en', true); await signIn(m, '0500000900', NEW_PASS);
      const id = (await db.setupImport.findFirstOrThrow({ where: { errorRows: { gt: 0 } } })).id;
      for (const u of ['/import', `/import/${id}`]) { await m.goto(BASE + u); await fits(m, u); assert(!/[\u0600-\u06ff]/.test((await m.locator('main h1, main h2, main th, main button').allInnerTexts()).join(' ')), `${u}: Arabic left in EN`); }
      await m.goto(`${BASE}/import`); await m.screenshot({ path: path.join(OUT, 'clean-m-import-en.png'), fullPage: true });
    });
    await step('مفاتيح API من الجوال: تُحفظ مشفّرة، ولا تظهر بعد الحفظ، ثم تُزال', async () => {
      const m = await open('ar', true), KEY = 'Demo-Key-Not-Real-77', card = m.locator('[data-provider=PETROAPP]');
      await signIn(m, '0500000900', NEW_PASS); await m.goto(`${BASE}/integrations`);
      await card.locator('.keys > summary').click(); await card.locator('input[name=baseUrl]').fill('http://localhost');
      for (const [k, v] of [['username', 'svc'], ['password', KEY], ['statuses', '1']]) await card.locator(`input[name=${k}]`).fill(v);
      await card.locator('.keys button.primary').click(); await card.locator('[role=alert]').waitFor(); assert((await db.providerCredential.count()) === 0, 'bad url saved');
      await card.locator('input[name=baseUrl]').fill('https://api.provider.example'); await card.locator('input[name=password]').fill(KEY);
      for (const [k, v] of [['username', 'svc'], ['statuses', '1']]) await card.locator(`input[name=${k}]`).fill(v);
      await fits(m, 'integrations'); await m.screenshot({ path: path.join(OUT, 'clean-m-keys.png'), fullPage: true });
      await card.locator('.keys button.primary').click(); await m.getByTestId('toast').waitFor();
      await m.goto(`${BASE}/integrations`); const html = await m.content(), row = await db.providerCredential.findFirstOrThrow();
      assert(!html.includes(KEY) && !row.sealed.includes(KEY), 'key leaked'); assert((await card.innerText()).includes('متوقف'), 'not ready after save');
      m.on('dialog', (d) => d.accept()); await card.locator('.keys > summary').click(); await card.getByText('إزالة المفاتيح').click(); await m.getByTestId('toast').waitFor();
      assert((await db.providerCredential.count()) === 0, 'not removed');
    });
    await step('لا أخطاء في وحدة التحكم ولا في سجل الخادم', async () => {
      assert(!errors.length, errors.slice(0, 4).join(' | ')); const s = log.split('\n').filter((l) => /⨯|Error:/.test(l)); assert(!s.length, s.slice(0, 3).join(' | '));
    });
  } finally { await b.close(); server.kill(); await db.$disconnect(); }
  console.log(`\n${pass}/${pass + fail} passed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
