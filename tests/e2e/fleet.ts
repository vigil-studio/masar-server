/**
 * اختبار متصفح للأقسام الجديدة: الحوادث والوثائق والربط، بالعربية والإنجليزية، على سطح المكتب ومحاكاة الجوال.
 * قاعدة مستقلة ومنفذ 3103، فيمكن تشغيله مع tests/e2e/run.ts في الوقت نفسه. التشغيل: npm run build ثم npm run test:e2e:fleet
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import path from 'node:path';
import ExcelJS from 'exceljs';
import { PrismaClient } from '@prisma/client';
import { launch, overflowX, type Watched } from './lib';
import type { Page } from 'playwright-core';

const PORT = 3103, BASE = `http://localhost:${PORT}`, OUT = path.resolve('test-results'), stamp = new Date().toISOString().replace(/[:.]/g, '-');
const DB = `file:${path.resolve('.tmp/e2e', `fleet-${stamp}.db`).replace(/\\/g, '/')}`;
let pass = 0, fail = 0;
async function step(name: string, fn: () => Promise<string | void>) {
  try { const d = await fn(); pass++; console.log(`✓ ${name}${d ? ` — ${d}` : ''}`); } catch (e) { fail++; console.log(`✗ ${name} — ${e instanceof Error ? e.message.slice(0, 2500) : e}`); }
}
function assert(c: unknown, m: string): asserts c { if (!c) throw new Error(m); }
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

(async () => {
  for (const d of ['screens', 'downloads']) mkdirSync(path.join(OUT, d), { recursive: true });
  mkdirSync('.tmp/e2e', { recursive: true });
  process.env.STORAGE_DIR = `./.tmp/e2e/storage-fleet-${stamp}`;
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: DB } });
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  const { seedDemo } = await import('../../src/server/seed');
  const { samplePdf } = await import('../../src/server/sample-files');
  await seedDemo(db, { fixedPasswords: true });
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env: { ...process.env, DATABASE_URL: DB, NODE_ENV: 'production', SESSION_SECRET: 'e2e-fleet-secret-e2e-fleet-secret-0001' } });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 500)); }
  const b = await launch(), all: Watched[] = [];
  const open = async (phone: string, label: string, lang: 'ar' | 'en', mobile = false) => {
    const ctx = await b.newContext({ ...(mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } }), acceptDownloads: true });
    await ctx.addCookies([{ name: 'masar_lang', value: lang, url: BASE }]);
    const page = await ctx.newPage(), errors: string[] = [];
    page.on('console', (m) => { if (m.type() === 'error' && !/tile\.openstreetmap|ERR_INTERNET|net::ERR/.test(m.text())) errors.push(`${page.url()} :: ${m.text().slice(0, 200)}`); });
    page.on('pageerror', (e) => errors.push(`${page.url()} :: ${e.message.slice(0, 200)}`));
    const w = { page, ctx, errors }; all.push(w);
    await page.goto(`${BASE}/login`); await page.fill('input[name=phone]', phone); await page.fill('input[name=password]', `Test-${label}-1234`);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login') && u.pathname !== '/'), page.click('form:has(input[name=password]) button[type=submit]')]);
    return w;
  };
  const fits = async (p: Page, n: string) => { const o = await overflowX(p); assert(o <= 1, `${n}: overflow ${o}px`); };
  const shot = (p: Page, n: string) => p.screenshot({ path: path.join(OUT, 'screens', `${n}.png`), fullPage: true });
  const submit = async (p: Page, sel: string) => {
    await p.evaluate(() => document.querySelectorAll('.toast button').forEach((x) => (x as HTMLElement).click()));
    await p.waitForTimeout(150);
    await p.locator(`${sel} button[type=submit]`).first().click();
    const n = p.locator('[data-testid=toast], form .notice[role=alert]').last(); await n.waitFor({ timeout: 15000 });
    return { bad: (await n.getAttribute('role')) === 'alert', text: await n.innerText() };
  };
  const v = async (code: string) => db.vehicle.findFirstOrThrow({ where: { code } });
  try {
    const d = await open('0500000011', 'D-1012', 'ar', true); let accId = 0;
    await step('المندوب (جوال، عربي): يسجل حادثًا لسيارته بصورة من شاشته الرئيسية', async () => {
      await d.page.locator('a[href="/driver/accidents/new"]').first().click(); await d.page.waitForURL(/accidents\/new/);
      await fits(d.page, 'نموذج الحادث');
      await d.page.fill('input[name=place]', 'حي تجريبي، شارع 1'); await d.page.fill('textarea[name=description]', 'احتكاك خفيف في المواقف، اختبار آلي');
      await d.page.setInputFiles('input[name=photos]', { name: 'a.png', mimeType: 'image/png', buffer: PNG });
      await shot(d.page, 'fleet-driver-accident-new-ar');
      await Promise.all([d.page.waitForURL(/\/driver\/accidents\/\d+/), d.page.locator('form:has(input[name=place]) button[type=submit]').click()]);
      accId = Number(new URL(d.page.url()).pathname.split('/').pop());
      const a = await db.accident.findUniqueOrThrow({ where: { id: accId }, include: { vehicle: true } });
      assert(a.vehicle.code === '12' && a.custodyId && a.driverId, 'custody snapshot'); assert(a.vehicle.opStatus === 'ACTIVE', 'status untouched');
      await fits(d.page, 'صفحة الحادث'); await shot(d.page, 'fleet-driver-accident-ar');
      return `#${a.number}`;
    });
    await step('المندوب لا يصل لحوادث أو ملفات أو وثائق أو صفحات غيره عبر الرابط', async () => {
      const get = async (u: string) => (await d.ctx.request.get(BASE + u, { maxRedirects: 0 })).status();
      const other = await db.accident.findFirstOrThrow({ where: { number: 1 } });
      assert((await get(`/driver/accidents/${other.id}`)) === 404, 'other accident');
      for (const e of ['accident', 'document']) { const f = await db.attachment.findFirstOrThrow({ where: { entity: e, NOT: { AND: [{ entity: 'accident' }, { entityId: accId }] } } }); assert((await get(`/api/files/${f.id}`)) === 403, `file ${e}`); }
      const mine = await db.attachment.findFirstOrThrow({ where: { entity: 'accident', entityId: accId } }); assert((await get(`/api/files/${mine.id}`)) === 200, 'own file');
      for (const u of [`/accidents/${accId}`, '/documents', '/integrations', `/vehicles/${other.vehicleId}?tab=documents`]) assert([303, 307, 404].includes(await get(u)), u);
      for (const t of ['accidents', 'documents']) assert((await get(`/api/export?type=${t}&format=xlsx`)) === 403, `export ${t}`);
    });

    const o = await open('0500000002', 'ops', 'en');
    await step('Ops (desktop, EN): follow up, assign, create repair issue, close needs a reason', async () => {
      await o.page.goto(`${BASE}/accidents`); assert((await o.page.locator('main').innerText()).includes('Accidents'), 'title'); await fits(o.page, 'accidents'); await shot(o.page, 'fleet-accidents-en');
      await o.page.goto(`${BASE}/accidents/${accId}`); await fits(o.page, 'accident'); await shot(o.page, 'fleet-accident-en');
      const st = 'form:has(select[name=status])';
      await o.page.selectOption(`${st} select[name=status]`, 'REVIEW'); assert(!(await submit(o.page, st)).bad, 'to review');
      await o.page.selectOption('select[name=assigneeId]', { index: 1 }); assert(!(await submit(o.page, 'form:has(select[name=assigneeId])')).bad, 'assign');
      const rep = o.page.locator('details:has(select[name=type])'); if (await rep.count()) await rep.first().locator('summary').click();
      const rf = 'form:has(select[name=type])'; await o.page.selectOption(`${rf} select[name=type]`, 'DAMAGE'); await o.page.fill(`${rf} [name=description]`, 'Repair rear bumper');
      await o.page.locator(`${rf} button[type=submit]`).click();
      for (let i = 0; i < 40 && !(await db.issue.count({ where: { accidentId: accId } })); i++) await o.page.waitForTimeout(250);
      assert((await db.issue.count({ where: { accidentId: accId } })) === 1, 'one linked issue');
      await o.page.goto(`${BASE}/accidents/${accId}`);
      await o.page.selectOption(`${st} select[name=status]`, 'CLOSED'); assert((await submit(o.page, st)).bad || (await db.accident.findUniqueOrThrow({ where: { id: accId } })).status !== 'CLOSED', 'closed without reason');
    });
    await step('Ops: towing expense from the accident waits for the owner, counted once', async () => {
      await o.page.goto(`${BASE}/expenses/new?accident=${accId}`);
      const tow = await db.expenseCategory.findFirstOrThrow({ where: { key: 'towing' } });
      await o.page.selectOption('select[name=categoryId]', String(tow.id)); await o.page.fill('input[name=description]', 'E2E towing'); await o.page.fill('input[name=amount]', '230'); await o.page.fill('input[name=docException]', 'e2e');
      await Promise.all([o.page.waitForURL(/\/expenses\/\d+/), o.page.locator('form:has(input[name=amount]) button[type=submit]').click()]);
      const e = await db.expense.findMany({ where: { accidentId: accId } }); assert(e.length === 1 && e[0].status === 'PENDING', `expenses ${e.length}`);
      await o.page.goto(`${BASE}/accidents/${accId}`); assert((await o.page.locator('main').innerText()).includes('230'), 'cost on accident');
    });
    await step('Ops: upload a document (Hijri date), replace it, old version kept; bad file rejected', async () => {
      const v23 = await v('23'); await o.page.goto(`${BASE}/documents/new?vehicle=${v23.id}&type=PERIODIC_INSPECTION`); await fits(o.page, 'document form');
      const f = 'form:has(input[name=files])'; await o.page.setInputFiles(`${f} input[name=files]`, { name: 'x.pdf', mimeType: 'application/pdf', buffer: Buffer.from('not a pdf') });
      assert((await submit(o.page, f)).bad, 'bad file accepted');
      await o.page.goto(`${BASE}/documents/new?vehicle=${v23.id}&type=PERIODIC_INSPECTION`);
      await o.page.setInputFiles(`${f} input[name=files]`, { name: 'v1.pdf', mimeType: 'application/pdf', buffer: samplePdf(['v1']) });
      await o.page.fill('input[name=expiryDate]', '1449-03-15'); assert((await submit(o.page, f)).bad, 'date without calendar accepted');
      await o.page.setInputFiles(`${f} input[name=files]`, { name: 'v1.pdf', mimeType: 'application/pdf', buffer: samplePdf(['v1']) });
      await o.page.fill('input[name=expiryDate]', '1449-03-15'); await o.page.selectOption('select[name=expiryCalendar]', 'HIJRI');
      await Promise.all([o.page.waitForURL(/tab=documents/), o.page.locator(`${f} button[type=submit]`).click()]);
      const card = o.page.locator('[data-doc=PERIODIC_INSPECTION]'); assert((await card.innerText()).includes('1449-03-15'), 'entered Hijri date shown'); await fits(o.page, 'documents tab');
      await card.locator('summary', { hasText: 'Upload new version' }).click();
      await card.locator('input[name=files]').setInputFiles({ name: 'v2.png', mimeType: 'image/png', buffer: PNG }); await card.locator('button[type=submit]').click();
      for (let i = 0; i < 40 && (await db.vehicleDocument.count({ where: { vehicleId: v23.id, type: 'PERIODIC_INSPECTION' } })) < 2; i++) await o.page.waitForTimeout(250);
      await o.page.reload(); const t = await card.innerText(); assert(t.includes('Previous versions (1)') && /No expiry date recorded|Expiry date not recorded/i.test(t), `card: ${t.replace(/\s+/g, ' ').slice(0, 200)}`);
      await shot(o.page, 'fleet-vehicle-documents-en');
    });
    await step('Issue form no longer offers “Accident” and points to the Accidents section', async () => {
      await o.page.goto(`${BASE}/issues/new`); assert((await o.page.locator('select[name=type] option[value=ACCIDENT]').count()) === 0, 'option'); assert((await o.page.locator('a[href^="/accidents/new"]').count()) >= 1, 'link');
    });

    const w = await open('0500000001', 'owner', 'ar');
    await step('الجوال: أزرار بحجم الإصبع، ورد كل صفحة دون 400 جزء من الثانية، ومفاتيح API مقفلة في العرض', async () => {
      const { page: m } = await open('0500000001', 'owner', 'ar', true), small: string[] = [], slow: string[] = [], car = await db.vehicle.findFirstOrThrow({ where: { code: '25' } });
      for (const u of ['/', '/vehicles', `/vehicles/${car.id}`, '/expenses', '/approvals', '/issues', '/accidents', '/documents', '/custody', '/reports', '/integrations']) {
        const r = await m.goto(BASE + u); await m.waitForLoadState('networkidle'); assert(r!.status() === 200, `${u} ${r!.status()}`);
        const ms = await m.evaluate(() => { const n = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming; return Math.round(n.responseEnd - n.requestStart); }); if (ms > 400) slow.push(`${u} ${ms}ms`);
        for (const x of await m.evaluate(() => [...document.querySelectorAll<HTMLElement>('main .btn, main button, main .seg a, main .tabs a, main summary, main select, .pager a')].filter((e) => e.offsetParent && e.getBoundingClientRect().height < 43.5).map((e) => `${e.className || e.tagName}:${Math.round(e.getBoundingClientRect().height)}:${e.innerText.trim().slice(0, 18)}`))) small.push(`${u} ${x}`);
      }
      const card = m.locator('[data-provider=PETROAPP]'); await m.goto(`${BASE}/integrations`); await card.locator('.keys > summary').click(); const lock = [await card.locator('.keys button.primary').count(), await card.locator('fieldset').evaluate((f) => (f as HTMLFieldSetElement).disabled)]; assert(lock[0] === 0 && lock[1] === true, `keys open in demo ${lock}`);
      assert(!small.length, `small ${small.length}: ${[...new Set(small)].slice(0, 45).join(' | ')}`); assert(!slow.length, `slow: ${slow.join(', ')}`);
    });
    await step('المالك: الوثائق والمرشحات والعدد يطابق الصفوف', async () => {
      await w.page.goto(`${BASE}/documents`); await fits(w.page, 'documents'); await shot(w.page, 'fleet-documents-ar');
      const link = w.page.locator('.flt', { hasText: 'منتهية' }), n = Number((await link.locator('b').innerText()).trim()); await link.click(); await w.page.waitForURL(/status=EXPIRED/);
      assert((await w.page.getByTestId('doc-table').locator('tbody tr').count()) === n && n > 0, `rows != ${n}`);
      return `${n} منتهية`;
    });
    await step('المالك: الربط يوضح أن المزوّدين غير مربوطين، والمحاكاة موسومة', async () => {
      await w.page.goto(`${BASE}/integrations`); await fits(w.page, 'integrations'); await shot(w.page, 'fleet-integrations-ar');
      for (const p of ['WAIE', 'PETROAPP', 'AWTL']) { const c = w.page.locator(`[data-provider=${p}]`); assert((await c.innerText()).includes('غير مربوط') && (await c.locator('button').count()) === 0, p); }
      assert((await w.page.locator('[data-provider=DEMO]').innerText()).includes('محاكاة'), 'label');
    });
    await step('المالك: تعارض وقود بين مصدرين تجريبيين يُحسم يدويًا ولا يُعتمد قبله', async () => {
      const sync = async (p: string) => submit(w.page, `[data-provider=${p}] form:has(button):has(input[value=${p}])`);
      assert(!(await sync('DEMO')).bad, 'sync a'); assert(!(await sync('DEMO2')).bad, 'sync b'); await w.page.reload();
      const open1 = await db.fuelTransaction.count({ where: { conflictState: 'OPEN' } }); assert(open1 === 2, `open ${open1}`);
      await w.page.goto(`${BASE}/approvals?type=fuel`); assert((await w.page.locator('input[name=ids]:disabled').count()) >= 1, 'conflicted row selectable');
      await w.page.goto(`${BASE}/integrations`); await shot(w.page, 'fleet-conflict-ar');
      const f = '.conflict form'; const opt = await w.page.locator(`${f} option[value^=SAME]`).first().getAttribute('value'); await w.page.selectOption(`${f} select[name=decision]`, opt!); assert(!(await submit(w.page, f)).bad, 'resolve');
      assert((await db.fuelTransaction.count({ where: { conflictState: 'OPEN' } })) === 0, 'still open'); assert((await db.expense.count({ where: { status: 'REJECTED', source: 'FUEL_PROVIDER' } })) === 1, 'one duplicate rejected');
    });
    await step('المالك: تقرير الحوادث منفصل، وتصدير Excel وPDF للحوادث والوثائق باللغتين', async () => {
      await w.page.goto(`${BASE}/reports?type=issues&from=2026-12-01&to=2026-12-31`); assert(!(await w.page.locator('main table').first().innerText()).includes('احتكاك خفيف في المواقف'), 'accident inside issues report');
      for (const type of ['accidents', 'documents']) for (const lang of ['ar', 'en']) for (const fmt of ['xlsx', 'pdf']) {
        const r = await w.ctx.request.get(`${BASE}/api/export?type=${type}&format=${fmt}&lang=${lang}&from=2026-12-01&to=2026-12-31`), buf = await r.body(); assert(r.status() === 200, `${type} ${fmt} ${r.status()}`);
        if (fmt === 'pdf') assert(buf.subarray(0, 5).toString() === '%PDF-' && /Plex/i.test(buf.toString('latin1')), 'pdf'); else { const wb = new ExcelJS.Workbook(); await wb.xlsx.load(buf as never); assert(wb.worksheets[0].rowCount > 3 && !!wb.worksheets[0].views?.[0]?.rightToLeft === (lang === 'ar'), 'xlsx'); }
      }
      return '8 ملفات';
    });
    await step('المالك: صفحة السيارة 25 تعرض الحادث وبلاغه، والتكلفة 350 مرة واحدة', async () => {
      const a = await db.accident.findFirstOrThrow({ where: { number: 1 } }); await w.page.goto(`${BASE}/vehicles/${a.vehicleId}?tab=accidents`); assert((await w.page.locator('main').innerText()).includes('#1'), 'tab');
      await w.page.goto(`${BASE}/accidents/${a.id}`); const t = await w.page.locator('main').innerText(); assert(t.includes('350') && !t.includes('700.00'), 'cost'); await shot(w.page, 'fleet-accident-ar');
    });
    for (const [lang, phone, label] of [['ar', '0500000001', 'owner'], ['en', '0500000002', 'ops']] as const) {
      const m = await open(phone, label, lang, true);
      await step(`الجوال (${lang}): لا تجاوز أفقي في الصفحات الجديدة والمعدّلة`, async () => {
        const a = await db.accident.findFirstOrThrow({ where: { number: 1 } });
        for (const u of ['/dashboard', '/accidents', '/accidents/new', `/accidents/${a.id}`, '/documents', '/documents/new', `/vehicles/${a.vehicleId}?tab=documents`, `/vehicles/${a.vehicleId}?tab=accidents`, '/integrations', '/fuel', '/reports?type=accidents', '/reports?type=documents', '/custody', '/contracts', ...(label === 'owner' ? ['/approvals', '/settings', '/users', '/activity'] : [])]) {
          const r = await m.page.goto(BASE + u); assert(r?.status() === 200, `${u} ${r?.status()}`); await fits(m.page, u);
        }
        await m.page.goto(`${BASE}/documents`); await shot(m.page, `fleet-m-documents-${lang}`); await m.page.goto(`${BASE}/accidents/${a.id}`); await shot(m.page, `fleet-m-accident-${lang}`); await m.page.goto(`${BASE}/integrations`); await shot(m.page, `fleet-m-integrations-${lang}`);
      });
    }
    await step('لا أخطاء في وحدة التحكم ولا في سجل الخادم', async () => {
      const e = all.flatMap((x) => x.errors); assert(!e.length, e.slice(0, 4).join(' | ')); const s = log.split('\n').filter((l) => /⨯|Error:/.test(l)); assert(!s.length, s.slice(0, 3).join(' | '));
    });
  } finally { await b.close(); server.kill(); await db.$disconnect(); }
  console.log(`\n${pass}/${pass + fail} passed`); process.exit(fail ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
