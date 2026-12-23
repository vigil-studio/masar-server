/**
 * اختبار المتصفح الشامل: يبني قاعدة اختبار مستقلة، يشغّل نسخة الإنتاج على منفذ منفصل، ثم يجري تدفقات المالك والمسؤول والمندوب.
 * التشغيل: npm run build ثم npm run test:e2e
 * الجوال هنا «محاكاة» بمقاس 390×844 ولمس، وليس جهازًا حقيقيًا.
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PrismaClient } from '@prisma/client';
import { launch, overflowX, type Watched } from './lib';
import type { Browser, Page } from 'playwright-core';

const PORT = 3101;
const BASE = `http://localhost:${PORT}`;
const stamp = new Date().toISOString().replace(/[:.]/g, '-');
const OUT = path.resolve('test-results');
const DB = `file:${path.resolve('.tmp/e2e', `${stamp}.db`).replace(/\\/g, '/')}`;
const PW = (label: string) => `Test-${label}-1234`;
const ACC = { owner: { phone: '0500000001', password: PW('owner') }, ops: { phone: '0500000002', password: PW('ops') }, d1012: { phone: '0500000011', password: PW('D-1012') }, d1023: { phone: '0500000016', password: PW('D-1023') } };

type R = { name: string; ok: boolean; detail?: string };
const results: R[] = [];
async function step(name: string, fn: () => Promise<string | void>) {
  try { const d = await fn(); results.push({ name, ok: true, detail: d || undefined }); console.log(`✓ ${name}${d ? ` — ${d}` : ''}`); }
  catch (e) { const m = e instanceof Error ? (process.env.E2E_VERBOSE ? e.message.slice(0, 1500) : e.message.split('\n')[0]) : String(e); results.push({ name, ok: false, detail: m }); console.log(`✗ ${name} — ${m}`); }
}
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m); }

async function page(b: Browser, o: { mobile?: boolean; lang: 'ar' | 'en' }): Promise<Watched> {
  const ctx = await b.newContext({ ...(o.mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } }), acceptDownloads: true });
  await ctx.addCookies([{ name: 'masar_lang', value: o.lang, url: BASE }]);
  const p = await ctx.newPage();
  const errors: string[] = [];
  p.on('console', (m) => { if (m.type() === 'error' && !/tile\.openstreetmap|ERR_INTERNET|net::ERR/.test(m.text())) errors.push(`${p.url()} :: ${m.text().slice(0, 200)}`); });
  p.on('pageerror', (e) => errors.push(`${p.url()} :: pageerror ${e.message.slice(0, 200)}`));
  p.on('requestfailed', () => {});
  return { page: p, ctx, errors };
}
async function login(p: Page, a: { phone: string; password: string }) {
  await p.goto(`${BASE}/login`);
  await p.fill('input[name=phone]', a.phone);
  await p.fill('input[name=password]', a.password);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith('/login') && u.pathname !== '/', { timeout: 30000 }), p.click('form:has(input[name=password]) button[type=submit]')]);
}
async function noOverflow(p: Page, label: string) { const o = await overflowX(p); assert(o <= 1, `${label}: horizontal overflow ${o}px`); }
async function okStatus(p: Page) {
  const n = p.locator('[data-testid=toast], form .notice[role=alert]').last();
  await n.waitFor({ timeout: 20000 });
  if ((await n.getAttribute('role')) === 'alert') throw new Error(`action error: ${(await n.innerText()).slice(0, 200)}`);
  const txt = await n.innerText();
  await p.evaluate(() => document.querySelector('.toast button')?.dispatchEvent(new MouseEvent('click', { bubbles: true })));
  return txt;
}
async function shot(p: Page, name: string) { await p.screenshot({ path: path.join(OUT, 'screens', `${name}.png`), fullPage: false }); }

(async () => {
  mkdirSync(path.join(OUT, 'screens'), { recursive: true });
  mkdirSync(path.join(OUT, 'downloads'), { recursive: true });
  mkdirSync('.tmp/e2e', { recursive: true });
  console.log('— تجهيز قاعدة اختبار مستقلة');
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: DB } });
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  process.env.STORAGE_DIR = `./.tmp/e2e/storage-${stamp}`;
  const { seedDemo } = await import('../../src/server/seed');
  await seedDemo(db, { fixedPasswords: true });

  console.log('— تشغيل نسخة الإنتاج على', BASE);
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env: { ...process.env, DATABASE_URL: DB, STORAGE_DIR: `./.tmp/e2e/storage-${stamp}`, NODE_ENV: 'production', SESSION_SECRET: process.env.SESSION_SECRET ?? 'e2e-only-secret-e2e-only-secret-e2e-only' }, stdio: 'pipe' });
  let serverLog = '';
  server.stdout.on('data', (d) => (serverLog += d)); server.stderr.on('data', (d) => (serverLog += d));
  for (let i = 0; i < 60; i++) { try { const r = await fetch(`${BASE}/login`); if (r.ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 1000)); }

  const b = await launch();
  const all: Watched[] = [];
  try {
    // ---------- المندوب: كلمة مرور مؤقتة ----------
    await step('مندوب بكلمة مؤقتة يُجبر على تغييرها أولًا (جوال، عربي)', async () => {
      const w = await page(b, { mobile: true, lang: 'ar' }); all.push(w);
      await login(w.page, ACC.d1023);
      assert(new URL(w.page.url()).pathname === '/change-password', 'not redirected to change-password');
      await w.page.goto(`${BASE}/driver`);
      assert(new URL(w.page.url()).pathname === '/change-password', 'driver page reachable before change');
      await w.page.fill('input[name=current]', ACC.d1023.password);
      await w.page.fill('input[name=next]', 'Changed-1023-xyz');
      await w.page.fill('input[name=confirm]', 'Changed-1023-xyz');
      await Promise.all([w.page.waitForURL(/\/driver/), w.page.click('form:has(input[name=next]) button[type=submit]')]);
      await noOverflow(w.page, '/driver');
    });

    // ---------- المندوب 1012: سيارته، العداد، بلاغ ----------
    const d = await page(b, { mobile: true, lang: 'ar' }); all.push(d);
    await step('المندوب يرى سيارته فقط ويحدّث العداد (جوال، عربي)', async () => {
      await login(d.page, ACC.d1012);
      assert(new URL(d.page.url()).pathname === '/driver', 'driver not on /driver');
      const code = (await d.page.getByTestId('my-car').textContent())?.trim();
      assert(code === '12', `my car is ${code}`);
      assert((await d.page.locator('nav.side, aside.side').count()) === 0, 'admin menu visible to driver');
      const v = await db.vehicle.findFirstOrThrow({ where: { code: '12' } });
      const last = await db.odometerReading.findFirstOrThrow({ where: { vehicleId: v.id, supersededById: null }, orderBy: { at: 'desc' } });
      await d.page.fill('form:has(input[aria-label]) input[name=odometer]', String(last.value + 35));
      await d.page.locator('form:has(input[name=odometer]):not(:has(input[name=custodyId]))').getByRole('button').click();
      await okStatus(d.page);
      await noOverflow(d.page, '/driver');
      await shot(d.page, 'driver-my-car-ar-mobile');
      return `odometer ${last.value} → ${last.value + 35}`;
    });
    await step('المندوب يرفض قراءة عداد أقل', async () => {
      await d.page.fill('form:has(input[aria-label]) input[name=odometer]', '10');
      await d.page.locator('form:has(input[name=odometer]):not(:has(input[name=custodyId]))').getByRole('button').click();
      await d.page.locator('[role=alert]').first().waitFor({ timeout: 15000 });
    });
    let newIssueId = 0;
    await step('المندوب يرفع بلاغًا مع «لا تصلح للاستخدام» دون تغيير حالة السيارة', async () => {
      await d.page.goto(`${BASE}/driver/issues/new`);
      await d.page.selectOption('select[name=type]', 'BREAKDOWN');
      await d.page.fill('textarea[name=description]', 'صوت غريب في المكابح الأمامية عند التوقف — اختبار آلي');
      await d.page.check('input[name=unusable]');
      await Promise.all([d.page.waitForURL(/\/driver\/issues\/\d+/), d.page.locator('form:has(textarea[name=description]) button[type=submit]').click()]);
      newIssueId = Number(new URL(d.page.url()).pathname.split('/').pop());
      const v = await db.vehicle.findFirstOrThrow({ where: { code: '12' } });
      assert(v.opStatus === 'ACTIVE', `status changed to ${v.opStatus}`);
      await noOverflow(d.page, 'driver issue');
      await shot(d.page, 'driver-issue-ar-mobile');
      return `issue id ${newIssueId}`;
    });
    await step('المندوب لا يصل لبلاغ أو ملف أو تصدير غيره بتغيير الرابط', async () => {
      const mine = await db.user.findFirstOrThrow({ where: { driverCode: 'D-1012' } });
      const other = await db.issue.findFirstOrThrow({ where: { reporterId: { not: mine.id } } });
      const r1 = await d.ctx.request.get(`${BASE}/driver/issues/${other.id}`); assert(r1.status() === 404, `other issue ${r1.status()}`);
      const r2 = await d.ctx.request.get(`${BASE}/issues/${other.id}`, { maxRedirects: 0 }); assert([303, 307, 302].includes(r2.status()) || (await r2.text()).includes('drv'), `staff issue page ${r2.status()}`);
      const r3 = await d.ctx.request.get(`${BASE}/api/export?type=costs&format=xlsx`); assert(r3.status() === 403, `export ${r3.status()}`);
      const att = await db.attachment.findFirst({ where: { NOT: { entity: 'issue', entityId: newIssueId } } });
      if (att) { const r4 = await d.ctx.request.get(`${BASE}/api/files/${att.id}`); assert([403, 404].includes(r4.status()), `file ${r4.status()}`); }
      return `issue 404, export 403${att ? ', file denied' : ''}`;
    });

    // ---------- المسؤول (إنجليزي، سطح مكتب) ----------
    const o = await page(b, { lang: 'en' }); all.push(o);
    await step('Ops: approve return, reassign, pickup on behalf (EN desktop)', async () => {
      await login(o.page, ACC.ops);
      assert((await o.page.getAttribute('html', 'dir')) === 'ltr', 'dir is not ltr');
      await o.page.goto(`${BASE}/custody`);
      const v21 = await db.vehicle.findFirstOrThrow({ where: { code: '21' } });
      const c = await db.custody.findFirstOrThrow({ where: { vehicleId: v21.id, status: 'RETURN_REQUESTED' } });
      const f = o.page.locator(`form:has(input[name=custodyId][value="${c.id}"])`).first();
      await f.getByRole('button').click();
      await okStatus(o.page);
      await o.page.reload();
      await o.page.selectOption('select[name=vehicleId]', String(v21.id));
      const drv = await db.user.findFirstOrThrow({ where: { id: c.driverId } });
      await o.page.selectOption('select[name=driverId]', String(drv.id));
      await o.page.fill('input[name=shift]', 'Morning');
      await o.page.locator('form:has(select[name=driverId]) button[type=submit]').click();
      await okStatus(o.page);
      const n = await db.custody.findFirstOrThrow({ where: { vehicleId: v21.id, status: 'PENDING_PICKUP' } });
      await o.page.reload();
      const pf = o.page.locator(`details:has(input[name=custodyId][value="${n.id}"])`);
      await pf.locator('summary').click();
      const last = await db.odometerReading.findFirstOrThrow({ where: { vehicleId: v21.id, supersededById: null }, orderBy: { at: 'desc' } });
      const pff = pf.locator('form:has(input[name=odometer])');
      await pff.locator('input[name=odometer]').fill(String(last.value));
      await pff.locator('[name=fuel]').fill('50');
      await pff.locator('button[type=submit]').click();
      await okStatus(o.page);
      const after = await db.custody.findUniqueOrThrow({ where: { id: n.id } });
      assert(after.status === 'ACTIVE' && after.pickupOnBehalf, 'pickup on behalf not recorded');
      await noOverflow(o.page, '/custody');
      await shot(o.page, 'ops-custody-en');
    });
    let expId = 0;
    await step('Ops: record an expense without document (with reason), awaits owner', async () => {
      await o.page.goto(`${BASE}/expenses/new`);
      const wash = await db.expenseCategory.findFirstOrThrow({ where: { key: 'wash' } });
      const v19 = await db.vehicle.findFirstOrThrow({ where: { code: '19' } });
      await o.page.selectOption('select[name=categoryId]', String(wash.id));
      await o.page.selectOption('select[name=vehicleId]', String(v19.id));
      await o.page.fill('input[name=description]', 'E2E car wash');
      await o.page.fill('input[name=amount]', '115');
      await o.page.fill('input[name=docException]', 'Receipt lost — e2e');
      await Promise.all([o.page.waitForURL(/\/expenses\/\d+/), o.page.locator('form:has(input[name=amount]) button[type=submit]').click()]);
      expId = Number(new URL(o.page.url()).pathname.split('/').pop());
      const e = await db.expense.findUniqueOrThrow({ where: { id: expId } });
      assert(e.status === 'PENDING' && e.total === 11500 && e.net === 10000 && e.vat === 1500, `expense ${e.status} ${e.total}/${e.net}/${e.vat}`);
      const r = await o.ctx.request.get(`${BASE}/approvals`); assert(r.status() === 404, `ops approvals ${r.status()}`);
      return 'net 100.00 + VAT 15.00 = 115.00';
    });
    await step('Ops: import orders report (preview → commit) and template download', async () => {
      await o.page.goto(`${BASE}/orders`);
      const [dl] = await Promise.all([o.page.waitForEvent('download'), o.page.locator('a[href*="format=xlsx&example=1"]').click()]);
      const tpl = path.join(OUT, 'downloads', 'template.xlsx'); await dl.saveAs(tpl);
      const wb = new ExcelJS.Workbook(); await wb.xlsx.readFile(tpl);
      assert(wb.getWorksheet('orders')?.getRow(1).getCell(1).value === 'row_type', 'template header');
      const csv = 'row_type,order_id,order_datetime,date,driver_code,orders_count\nsingle,E2E-1,2026-12-21 09:30,,D-1012,1\nsingle,E2E-2,2026-12-21 10:10,,D-1012,1\nsingle,E2E-3,2026-12-21 10:20,,D-9999,1\n';
      await o.page.setInputFiles('input[name=file]', { name: 'e2e.csv', mimeType: 'text/csv', buffer: Buffer.from(csv) });
      await o.page.fill('input[name=periodStart]', '2026-12-21'); await o.page.fill('input[name=periodEnd]', '2026-12-21');
      await Promise.all([o.page.waitForURL(/\/orders\/\d+/), o.page.locator('form:has(input[name=file]) button[type=submit]').click()]);
      const body = await o.page.locator('main').innerText();
      assert(/D-9999/.test(body) || /Unknown driver|unknown/i.test(body), 'rejected row not listed');
      await o.page.check('input[name=acceptRejected]');
      await o.page.locator('form:has(input[name=acceptRejected]) button[type=submit]').click();
      // إشعار المعاينة قد يكون ما زال ظاهرًا: ننتظر إشعار الاعتماد نفسه
      await o.page.getByTestId('toast').filter({ hasText: 'Report committed' }).waitFor({ timeout: 20000 });
      assert((await db.orderRow.count({ where: { orderRef: { in: ['E2E-1', 'E2E-2'] }, committed: true } })) === 2, 'rows not committed');
      await shot(o.page, 'ops-orders-batch-en');
      return '2 valid, 1 rejected (unknown driver)';
    });

    // ---------- المالك (عربي، سطح مكتب) ----------
    const w = await page(b, { lang: 'ar' }); all.push(w);
    await step('المالك يعتمد مصروف المسؤول من صفحة الاعتمادات', async () => {
      await login(w.page, ACC.owner);
      assert((await w.page.getAttribute('html', 'dir')) === 'rtl', 'dir is not rtl');
      await w.page.goto(`${BASE}/approvals?e=${expId}`);
      const f = w.page.locator(`form:has(input[name=id][value="${expId}"]):has(input[name=decision][value=approve])`);
      await f.locator('button[type=submit]').click();
      await okStatus(w.page);
      const e = await db.expense.findUniqueOrThrow({ where: { id: expId } });
      assert(e.status === 'APPROVED', `status ${e.status}`);
      await noOverflow(w.page, '/approvals');
      await shot(w.page, 'owner-approvals-ar');
    });
    await step('المالك: فاتورة تتجاوز التقدير لا تُعتمد دون موافقة صريحة', async () => {
      const over = await db.expense.findFirstOrThrow({ where: { overrun: true, status: 'PENDING' } });
      await w.page.goto(`${BASE}/approvals?e=${over.id}`);
      const f = w.page.locator(`form:has(input[name=id][value="${over.id}"]):has(input[name=decision][value=approve])`);
      await f.locator('button[type=submit]').click();
      await f.locator('[role=alert]').waitFor({ timeout: 15000 });
      assert((await db.expense.findUniqueOrThrow({ where: { id: over.id } })).status === 'PENDING', 'approved without ack');
      await f.locator('input[name=overrun]').check();
      await f.locator('button[type=submit]').click();
      await w.page.getByTestId('toast').waitFor({ timeout: 20000 });
      assert((await db.expense.findUniqueOrThrow({ where: { id: over.id } })).status === 'APPROVED', 'not approved with ack');
    });
    await step('المالك: مثال السيارة 12 لنوفمبر = 3.00 ريال للطلب', async () => {
      const v = await db.vehicle.findFirstOrThrow({ where: { code: '12' } });
      await w.page.goto(`${BASE}/vehicles/${v.id}?from=2026-11-01&to=2026-11-30`);
      const t = await w.page.getByTestId('per-order').first().innerText();
      assert(t.includes('3.00') && t.includes('1,200.00') && t.includes('400'), `metric text: ${t.replace(/\s+/g, ' ').slice(0, 160)}`);
      assert(t.includes('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة'), 'label');
      let main = await w.page.locator('main').innerText();
      assert(main.includes('قبل أجور المناديب') && main.includes('الملخص المالي') && main.includes('الحالة التشغيلية') && !main.includes('الخدمات المشمولة') && !main.includes('سجل العهد'), 'overview tab only');
      await w.page.locator('.tabs a', { hasText: 'العقد' }).click(); await w.page.waitForURL(/tab=contract/);
      main = await w.page.locator('main').innerText();
      assert(main.includes('الخدمات المشمولة') && !main.includes('الملخص المالي'), 'contract tab');
      await w.page.locator('.tabs a', { hasText: 'العهد' }).click(); await w.page.waitForURL(/tab=custody/);
      assert((await w.page.locator('main').innerText()).includes('سجل العهد'), 'custody tab');
      await w.page.goto(`${BASE}/vehicles/${v.id}?from=2026-11-01&to=2026-11-30`);
      await w.page.goto(`${BASE}/vehicles/${v.id}?tab=expenses&from=2026-11-01&to=2026-11-30`);
      const rows = (await w.page.locator('.tbl td.r').allInnerTexts()).map((x) => Number(x.replace(/,/g, '')));
      assert(rows.slice(0, -1).reduce((a, b) => a + b, 0) === rows.at(-1) && rows.at(-1) === 1200, `expense summary ${rows}`);
      await w.page.goto(`${BASE}/vehicles/${v.id}?from=2026-11-01&to=2026-11-30`);
      await noOverflow(w.page, 'vehicle 12');
      await shot(w.page, 'owner-vehicle12-nov-ar');
      return t.replace(/\s+/g, ' ').slice(0, 120);
    });
    await step('المالك: لوحة التحكم والفترة الافتراضية والحالات', async () => {
      await w.page.goto(`${BASE}/dashboard`);
      await noOverflow(w.page, '/dashboard');
      const txt = await w.page.locator('main').innerText();
      assert(/2026/.test(txt), 'no period shown');
      assert((await w.page.locator('.kpi').count()) === 4, '4 KPIs');
      const num = (x: string) => Number(x.replace('−', '-').replace(/[^\d.-]/g, ''));
      const st3 = (await w.page.locator('.kpis .kpi-v').allInnerTexts()).map(num);
      const cars = await db.vehicle.count({ where: { archived: false } });
      const wait = await db.custody.count({ where: { status: 'PENDING_PICKUP', vehicle: { opStatus: 'ACTIVE', archived: false } } });
      assert(st3.reduce((a, b) => a + b, 0) + wait === cars, `states ${st3} + ${wait} awaiting != ${cars}`);
      const eq = (await w.page.locator('.brk-net bdi').allInnerTexts()).map(num);
      assert(eq.length === 3 && Math.abs(eq[0] + eq[1] - eq[2]) < 0.01, `total - settlements = net: ${eq}`);
      assert((await w.page.locator('.cchart').count()) === 1, 'one cost chart');
      const tk = await w.page.locator('.tasks li').count();
      assert(tk >= 1 && tk <= 3, 'top tasks ' + tk);
      assert((await w.page.locator('.vrow, .map').count()) === 0, 'no fleet list or map on home');
      const navs = await w.page.locator('.bar-link').allInnerTexts();
      for (const n of ['الأسطول', 'العقود', 'البلاغات', 'المصاريف', 'التقارير']) assert(navs.some((x) => x.includes(n)), 'nav ' + n);
      await shot(w.page, 'owner-dashboard-ar');
      await w.page.locator('.kpi.st-stopped').click(); await w.page.waitForURL(/status=stopped/);
      const st = await w.page.locator('.vrow:not(.vhead) .v-state').allInnerTexts();
      assert(st.length > 0 && st.every((x) => !/عاملة|متاحة/.test(x)), 'stopped filter ' + st.join('|'));
      await w.page.locator('.vrow:not(.vhead) .v-id').first().click();
      await w.page.locator('.drawer .q-num').waitFor({ timeout: 10000 });
      await w.page.keyboard.press('Escape'); await w.page.waitForURL((u) => !u.search.includes('car='));
      return `${tk} tasks; KPI → ${st.length} stopped; quick summary opens/closes`;
    });
    for (const fmt of ['xlsx', 'pdf'] as const) {
      for (const lang of ['ar', 'en'] as const) {
        await step(`تصدير تقرير التكاليف ${fmt.toUpperCase()} (${lang}) يُفتح ويطابق المرشحات`, async () => {
          await w.ctx.addCookies([{ name: 'masar_lang', value: lang, url: BASE }]);
          await w.page.goto(`${BASE}/reports?type=costs&from=2026-11-01&to=2026-11-30`);
          const [dl] = await Promise.all([w.page.waitForEvent('download', { timeout: 60000 }), w.page.getByTestId(`export-${fmt}`).click()]);
          const file = path.join(OUT, 'downloads', `costs-nov-${lang}.${fmt}`); await dl.saveAs(file);
          const buf = readFileSync(file);
          if (fmt === 'xlsx') {
            const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as any);
            const ws = wb.worksheets[0];
            let found = false;
            ws.eachRow((r) => { if (String(r.getCell(1).value) === '12' && Number(r.getCell(9).value) === 1200 && Number(r.getCell(13).value) === 3) found = true; });
            assert(found, 'row for car 12 with net 1200 and per-order 3 not found');
            assert(ws.views?.[0]?.rightToLeft === (lang === 'ar'), 'sheet direction');
            return `${buf.length} bytes, car 12: 1200 / 3`;
          }
          assert(buf.subarray(0, 5).toString() === '%PDF-', 'not a PDF');
          const s = buf.toString('latin1');
          assert(/IBMPlexSans/i.test(s) || /Plex/i.test(s), 'Plex font not embedded');
          return `${buf.length} bytes, %PDF, Plex font embedded`;
        });
      }
    }
    await w.ctx.addCookies([{ name: 'masar_lang', value: 'ar', url: BASE }]);
    await step('المالك: الخريطة التجريبية تعرض الوسم الدائم والنص المطلوب', async () => {
      await w.page.goto(`${BASE}/map`); await w.page.waitForURL(/view=map/);
      assert((await w.page.locator('.vrow').count()) === 0, 'list shown with map');
      const txt = await w.page.locator('main').innerText();
      assert(txt.includes('تتبّع تجريبي — ليس موقعًا حيًا'), 'map label');
      assert(txt.includes('يتاح التتبّع الفعلي عند توفر مزوّد خدمة يدعم الربط عبر API ومنح صلاحية الوصول.'), 'required sentence');
      await w.page.waitForTimeout(1500);
      await shot(w.page, 'owner-map-ar');
    });
    await step('المالك: جلب الوقود مرتين لا يكرر السجلات', async () => {
      const before = await db.expense.count({ where: { source: 'FUEL_PROVIDER' } });
      await w.page.goto(`${BASE}/fuel`);
      for (let i = 0; i < 2; i++) { await w.page.locator('main form button[type=submit]').first().click(); await okStatus(w.page); await w.page.waitForTimeout(300); }
      const after = await db.expense.count({ where: { source: 'FUEL_PROVIDER' } });
      const dup = await db.$queryRawUnsafe<{ n: bigint }[]>(`SELECT COUNT(*) n FROM (SELECT sourceRef FROM Expense WHERE source='FUEL_PROVIDER' GROUP BY sourceRef HAVING COUNT(*)>1)`);
      assert(Number(dup[0].n) === 0, 'duplicates');
      return `${before} → ${after}, no duplicates`;
    });
    await step('المالك: إنشاء مستخدم يعرض كلمة مؤقتة مرة واحدة', async () => {
      await w.page.goto(`${BASE}/users`);
      const role = await db.role.findFirstOrThrow({ where: { kind: 'DRIVER' } });
      const f = w.page.locator('form:has(input[name=phone]):has(select[name=roleId])').last();
      await f.locator('input[name=name]').fill('مندوب اختبار آلي');
      await f.locator('input[name=phone]').fill('0500000099');
      await f.locator('select[name=roleId]').selectOption(String(role.id));
      await f.locator('input[name=driverCode]').fill('D-1099');
      await f.locator('button[type=submit]').click();
      await w.page.getByTestId('temp-password').waitFor({ timeout: 15000 });
      await w.page.reload();
      assert((await w.page.getByTestId('temp-password').count()) === 0, 'temp password still visible after reload');
    });

    // ---------- المالك على الجوال (إنجليزي) ----------
    await step('سهم التغيير يشير إلى القيمة الجديدة في اللغتين', async () => {
      const i = await db.issue.findFirstOrThrow({ where: { number: 1002 } });
      const seen: string[] = [];
      for (const lang of ['ar', 'en'] as const) {
        const w = await page(b, { lang }); all.push(w); await login(w.page, ACC.owner);
        for (const url of [`/issues/${i.id}`, `/vehicles/${i.vehicleId}?tab=status`]) {
          await w.page.goto(BASE + url);
          const g = await w.page.locator('.timeline .chg').first().evaluate((e) => { const [from, arrow, , to] = [...e.children].map((c) => c.getBoundingClientRect()); return { from: from.x, arrow: arrow.x, to: to.x, sign: e.children[1].textContent }; });
          assert(lang === 'ar' ? g.sign === '←' && g.to < g.arrow && g.arrow < g.from : g.sign === '→' && g.from < g.arrow && g.arrow < g.to, `${lang} ${url} ${JSON.stringify(g)}`);
        }
        seen.push(lang);
      }
      return seen.join(', ');
    });
    await step('سجل البلاغ بالإنجليزية: أسماء المراحل مترجمة، والتاريخ لا يختلط باسم المندوب', async () => {
      const w = await page(b, { lang: 'en' }); all.push(w); await login(w.page, ACC.owner);
      const names = (await db.issueStage.findMany()).map((s) => s.nameAr);
      for (const i of await db.issue.findMany()) {
        await w.page.goto(`${BASE}/issues/${i.id}`);
        const heads = await w.page.locator('.timeline li > div:first-child').allInnerTexts();
        assert(heads.length > 0 && !heads.some((h) => names.some((n) => h.includes(n))), `Arabic stage in #${i.number}: ${heads.join(' | ')}`);
        // الترتيب المرئي: الاسم كاملًا، ثم التاريخ كاملًا
        const bad = await w.page.locator('.timeline .when').evaluateAll((els) => els.filter((e) => {
          const name = e.querySelector('bdi')!.getBoundingClientRect(); const r = document.createRange(); r.setStart(e, 1); r.setEnd(e, e.childNodes.length);
          return [...r.getClientRects()].some((x) => x.width > 0 && x.top < name.bottom - 2 && x.left < name.right - 1);
        }).map((e) => e.textContent));
        assert(bad.length === 0, `mixed name and date: ${bad[0]}`);
      }
      const d = await page(b, { mobile: true, lang: 'en' }); all.push(d); await login(d.page, ACC.d1012);
      const mine = await db.issue.findFirstOrThrow({ where: { number: 1001 } });
      await d.page.goto(`${BASE}/driver/issues/${mine.id}`);
      const log = await d.page.locator('.timeline').innerText();
      assert(log.includes('Closed') && !names.some((n) => log.includes(n)), `driver log: ${log}`);
    });
    await step('Owner on mobile (EN): no horizontal overflow, menu opens', async () => {
      const m = await page(b, { mobile: true, lang: 'en' }); all.push(m);
      await login(m.page, ACC.owner);
      for (const p of ['/dashboard', '/vehicles', '/custody', '/issues', '/expenses', '/approvals', '/reports', '/compare?v=1&v=2', '/orders', '/users', '/settings']) {
        await m.page.goto(BASE + p); await noOverflow(m.page, p);
      }
      // سجل العهد يُقرأ كاملًا على الجوال: لا عمود مقصوص داخل البطاقة
      for (const v of await db.vehicle.findMany({ where: { archived: false } })) {
        await m.page.goto(`${BASE}/vehicles/${v.id}?tab=custody`);
        const cut = await m.page.locator('.tabpanel .table-wrap').evaluateAll((els) => els.map((e) => e.scrollWidth - e.clientWidth));
        assert(cut.every((x) => x <= 1), `custody history of ${v.code} is cut by ${cut}px`);
      }
      await m.page.goto(`${BASE}/dashboard`);
      await m.page.locator('.tabbar button[aria-expanded]').click();
      await m.page.locator('.sheet a[href="/reports"]').first().waitFor({ state: 'visible', timeout: 5000 });
      await shot(m.page, 'owner-dashboard-en-mobile');
    });
    await step('كل الصفحات: لا أخطاء في وحدة التحكم', async () => {
      const errs = all.flatMap((x) => x.errors);
      assert(errs.length === 0, errs.slice(0, 5).join(' | '));
    });
  } finally {
    await b.close();
    server.kill();
    await db.$disconnect();
  }
  const passed = results.filter((r) => r.ok).length;
  writeFileSync(path.join(OUT, 'e2e-results.json'), JSON.stringify({ at: new Date().toISOString(), base: BASE, db: DB, passed, total: results.length, results, note: 'Mobile = emulated viewport 390x844 with touch, not a physical device.' }, null, 2));
  writeFileSync(path.join(OUT, 'e2e-server.log'), serverLog);
  console.log(`\n${passed}/${results.length} passed`);
  process.exit(passed === results.length ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
