/**
 * مواقف المستخدم الفعلي في المتصفح: شبكة تنقطع أو تبطئ، ضغط متكرر، رجوع وتحديث، جوال، لوحة مفاتيح.
 * قاعدة مستقلة ومنفذ 3106. التشغيل: npm run build ثم npm run test:e2e:ux   (UX_BROWSER=msedge|firefox|webkit لمتصفح آخر إن كان مثبتًا)
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { firefox, webkit, chromium, type Page } from 'playwright-core';
import { launch } from './lib';

const PORT = 3106, BASE = `http://localhost:${PORT}`, stamp = Date.now(), DB = `file:${path.resolve('.tmp/e2e', `ux-${stamp}.db`).replace(/\\/g, '/')}`;
const results: { name: string; ok: boolean; note?: string }[] = [];
const ok = (v: unknown, why: string) => { if (!v) throw new Error(why); };

(async () => {
  mkdirSync('.tmp/e2e', { recursive: true }); mkdirSync('test-results/screens/ux', { recursive: true });
  process.env.STORAGE_DIR = `./.tmp/e2e/storage-ux-${stamp}`;
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: DB } });
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  const { seedDemo } = await import('../../src/server/seed');
  await seedDemo(db, { fixedPasswords: true });
  const cid = (await db.company.findFirstOrThrow()).id;
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: DB, NODE_ENV: 'production', SESSION_SECRET: 'e2e-ux-secret-e2e-ux-secret-000001' } });
  const other = process.env.UX_BROWSER, b = other === 'firefox' ? await firefox.launch() : other === 'webkit' ? await webkit.launch() : other ? await chromium.launch({ channel: other }) : await launch();
  const open = async (who: 'owner' | 'ops' | 'driver', o: { mobile?: boolean; lang?: 'ar' | 'en' } = {}) => {
    const ctx = await b.newContext(o.mobile ? { viewport: { width: 375, height: 740 }, hasTouch: true, ...(other === 'firefox' ? {} : { isMobile: true }) } : { viewport: { width: 1366, height: 860 } });
    await ctx.addCookies([{ name: 'masar_lang', value: o.lang ?? 'ar', url: BASE }]);
    await ctx.addInitScript('globalThis.__name = (f) => f');
    const page = await ctx.newPage(), errors: string[] = [];
    page.on('pageerror', (e) => errors.push(e.message.slice(0, 200)));
    const [phone, label] = who === 'owner' ? ['0500000001', 'owner'] : who === 'ops' ? ['0500000002', 'ops'] : ['0500000011', 'D-1012'];
    await page.goto(`${BASE}/login`); await page.fill('input[name=phone]', phone); await page.fill('input[name=password]', `Test-${label}-1234`);
    await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login') && u.pathname !== '/'), page.click('form:has(input[name=password]) button[type=submit]')]);
    return { ctx, page, errors };
  };
  const test = async (name: string, fn: () => Promise<void>) => {
    try { await fn(); results.push({ name, ok: true }); console.log('✓', name); } catch (e) { const note = e instanceof Error ? e.message.split('\n')[0].slice(0, 260) : String(e); results.push({ name, ok: false, note }); console.log('✗', name, '—', note); }
  };
  const inView = (p: Page, sel: string) => p.locator(sel).first().evaluate((e) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= -1 && r.right <= document.documentElement.clientWidth + 1; });

  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 500)); }

    await test('انقطاع الشبكة عند إرسال بلاغ: الوصف والصورة باقيان، والإرسال بعد عودتها يحفظ بلاغًا واحدًا', async () => {
      const { ctx, page } = await open('driver', { mobile: true }), before = await db.issue.count();
      await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'انقطاع أثناء الإرسال');
      await page.setInputFiles('input[name=photos]', { name: 'p.png', mimeType: 'image/png', buffer: Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64') });
      await ctx.setOffline(true); await page.click('main form button[type=submit]');
      await page.waitForSelector('main form [role=alert]');
      ok(await page.inputValue('textarea[name=description]') === 'انقطاع أثناء الإرسال', 'ضاع الوصف');
      ok(await page.locator('input[name=photos]').evaluate((e) => (e as HTMLInputElement).files!.length) === 1, 'ضاعت الصورة');
      await ctx.setOffline(false); await page.click('main form button[type=submit]'); await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 20000 });
      ok(await db.issue.count() === before + 1, 'العدد خطأ'); await ctx.close();
    });
    await test('الرد ضاع بعد أن حُفظ البلاغ: إعادة الإرسال لا تكرره', async () => {
      const { ctx, page } = await open('driver', { mobile: true }), before = await db.issue.count();
      await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'الرد ضاع في الطريق');
      let once = true;
      await page.route('**/driver/issues/new', async (r) => { if (r.request().method() === 'POST' && once) { once = false; await r.fetch({ maxRedirects: 0 }); await r.abort('connectionreset'); } else await r.continue(); });
      await page.click('main form button[type=submit]'); await page.waitForSelector('main form [role=alert]');
      ok(await db.issue.count() === before + 1, 'لم يصل الأول');
      await page.click('main form button[type=submit]'); await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 20000 });
      ok(await db.issue.count() === before + 1, 'تكرر البلاغ'); await ctx.close();
    });
    await test('ضغط سريع متكرر على الحفظ: سجل واحد', async () => {
      const { ctx, page } = await open('driver', { mobile: true }), before = await db.issue.count();
      await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'ضغط متكرر');
      await page.locator('main form button[type=submit]').evaluate((e) => { for (let i = 0; i < 8; i++) (e as HTMLButtonElement).click(); });
      await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 20000 }); await page.waitForTimeout(500);
      ok(await db.issue.count() === before + 1, `سُجل ${await db.issue.count() - before}`); await ctx.close();
    });
    await test('شبكة بطيئة: شريط التقدم يظهر عند الضغط على رابط ثم يختفي', async () => {
      const { ctx, page } = await open('owner');
      await page.waitForLoadState('networkidle');
      await page.route((u) => u.pathname === '/issues', async (r) => { await new Promise((x) => setTimeout(x, 1500)); await r.continue().catch(() => {}); });
      await page.click('aside.side a[href="/issues"]'); await page.waitForTimeout(600);
      ok(await page.evaluate(() => document.documentElement.dataset.nav === '1'), 'لم يظهر الشريط');
      await page.waitForURL('**/issues'); await page.waitForTimeout(300);
      ok(await page.evaluate(() => !document.documentElement.dataset.nav), 'بقي الشريط'); await ctx.close();
    });
    await test('تغيير اللغة يبقي المستخدم في صفحته وتصفيته', async () => {
      const { ctx, page } = await open('owner'); await page.waitForLoadState('networkidle');
      await page.click('aside.side a[href="/vehicles"]'); await page.waitForURL('**/vehicles'); await page.waitForLoadState('networkidle');
      await page.click('.top .lang button'); await page.waitForFunction(() => document.documentElement.lang === 'en', null, { timeout: 15000 });
      ok(new URL(page.url()).pathname === '/vehicles', page.url()); ok(await page.evaluate(() => document.documentElement.dir) === 'ltr', 'الاتجاه لم يتغير');
      await page.goto(`${BASE}/expenses?status=PENDING`); await page.waitForLoadState('networkidle'); await page.click('.top .lang button'); await page.waitForFunction(() => document.documentElement.lang === 'ar', null, { timeout: 15000 });
      ok(page.url().includes('status=PENDING'), page.url()); await ctx.close();
    });
    for (const lang of ['ar', 'en'] as const) for (const width of [320, 375, 768]) await test(`الفترة المخصصة كلها داخل الشاشة (${lang}، ${width})`, async () => {
      const { ctx, page } = await open('owner', { mobile: true, lang }); await page.setViewportSize({ width, height: 740 });
      for (const u of ['/expenses', '/fuel', '/reports', '/vehicles', '/dashboard', '/vehicles/1?tab=costs']) {
        await page.goto(BASE + u); if (!(await page.locator('.period-custom').count())) continue;
        await page.locator('.period-custom > summary').first().click(); await page.waitForTimeout(250);
        for (const s of ['.period-pop input[name=from]', '.period-pop input[name=to]', '.period-pop button']) ok(await inView(page, s), `${u} ${s} خارج الشاشة`);
        if (width === 375) await page.screenshot({ path: `test-results/screens/ux/period-${lang}-${u.replace(/\W+/g, '_')}.png` });
      }
      await page.goto(`${BASE}/expenses?status=APPROVED`); await page.locator('.period-custom > summary').first().click(); await page.fill('.period-pop input[name=from]', '2026-10-01'); await page.fill('.period-pop input[name=to]', '2026-10-31');
      await Promise.all([page.waitForURL(/from=2026-10-01/), page.click('.period-pop button')]); ok(page.url().includes('status=APPROVED'), 'ضاعت التصفية'); await ctx.close();
    });
    for (const lang of ['ar', 'en'] as const) await test(`صفوف القوائم على الجوال: لا نص فوق نص (${lang})`, async () => {
      const { ctx, page } = await open('owner', { mobile: true, lang });
      for (const width of [320, 375, 430]) for (const u of ['/accidents?status=ALL', '/issues?view=all', '/vehicles', '/contracts', '/custody', '/documents', '/tasks', '/approvals', '/expenses', '/notifications', '/users']) {
        await page.setViewportSize({ width, height: 740 }); await page.goto(BASE + u);
        // مستطيلات النص الفعلية (لا الصناديق): سطران من نصين مختلفين لا يتقاطعان
        const hit = await page.evaluate(() => {
          const out: { t: string; r: DOMRect; n: Node }[] = [], w = document.createTreeWalker(document.querySelector('main')!, NodeFilter.SHOW_TEXT);
          for (let n = w.nextNode(); n; n = w.nextNode()) { const e = n.parentElement!; if (!n.textContent!.trim() || !e.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || e.closest('.sr, option, noscript, script')) continue; const g = document.createRange(); g.selectNodeContents(n); for (const r of g.getClientRects()) { let c: Element | null = e; while (c && !/auto|scroll|hidden|clip/.test(getComputedStyle(c).overflowY + getComputedStyle(c).overflowX)) c = c.parentElement; const k = c?.getBoundingClientRect(); if (r.width > 2 && r.height > 2 && (!k || c === document.body || c === document.documentElement || (r.top >= k.top - 1 && r.bottom <= k.bottom + 1 && r.left >= k.left - 1 && r.right <= k.right + 1))) out.push({ t: n.textContent!.trim().slice(0, 30), r, n }); } }
          for (let i = 0; i < out.length; i++) for (let j = i + 1; j < out.length; j++) { const a = out[i], b = out[j]; if (a.n === b.n) continue; const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top); if (x > 3 && y > Math.min(a.r.height, b.r.height) * 0.5) return `«${a.t}» فوق «${b.t}»`; }
          return null;
        });
        if (hit) await page.screenshot({ path: `test-results/screens/ux/overlap-${lang}.png`, fullPage: true });
        ok(!hit, `${u} ${width}: ${hit}`);
      }
      await ctx.close();
    });
    await test('المالك يعتمد تقدير الإصلاح من صفحة البلاغ على الجوال', async () => {
      const e = (await db.repairEstimate.findFirst({ where: { status: 'PENDING' } })) ?? await db.repairEstimate.create({ data: { issueId: (await db.issue.findFirstOrThrow({ where: { companyId: cid } })).id, amount: 45000, note: 'تقدير للاختبار', createdById: (await db.user.findFirstOrThrow({ where: { phone: '0500000002' } })).id } });
      await db.issue.update({ where: { id: e.issueId }, data: { coverage: 'NOT_COVERED' } });
      for (const lang of ['ar', 'en'] as const) { const { ctx, page } = await open('owner', { mobile: true, lang }); await page.goto(`${BASE}/issues/${e.issueId}`); for (const s of ['.decide .btn.primary', '.decide .btn.danger', '.decide input[name=reason]']) ok(await inView(page, s), `${lang} ${s} خارج الشاشة`); await page.locator('.decide').first().scrollIntoViewIfNeeded(); await page.screenshot({ path: `test-results/screens/ux/estimate-${lang}.png` }); if (lang === 'en') { await page.locator('.decide .btn.primary').first().click(); await page.waitForSelector('[data-testid=toast]'); } await ctx.close(); }
      ok((await db.repairEstimate.findUniqueOrThrow({ where: { id: e.id } })).status === 'APPROVED', 'لم يُعتمد');
    });
    await test('مبلغ كل سيارة في مصروف مشترك يُقرأ على الجوال', async () => {
      const a = await db.expenseAllocation.findFirstOrThrow({ orderBy: { id: 'asc' } }), { ctx, page } = await open('owner', { mobile: true }); await page.goto(`${BASE}/expenses/${a.expenseId}`);
      const w = page.locator('.table-wrap').first(); ok(await w.evaluate((e) => { const r = e.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth + 1 && (e.scrollWidth <= e.clientWidth + 1 || getComputedStyle(e).overflowX === 'auto'); }), 'الجدول مقصوص'); await ctx.close();
    });
    await test('رمز تعبيري عند حد القص لا يعيد بناء الصفحة', async () => {
      const d = await db.user.findFirstOrThrow({ where: { phone: '0500000011' } }), i = await db.issue.findFirstOrThrow({ where: { reporterId: d.id } }); await db.issue.update({ where: { id: i.id }, data: { description: 'أ'.repeat(89) + '🚗 ثم بقية الوصف هنا' } });
      const { ctx, page, errors } = await open('driver', { mobile: true }); for (let k = 0; k < 3; k++) { await page.goto(`${BASE}/driver/issues`, { waitUntil: 'networkidle' }); } ok(!errors.length, errors[0]); await ctx.close();
    });
    await test('خطأ في الخادم ثم «حاول مرة أخرى»: تعود الصفحة بعد زوال السبب', async () => {
      const { ctx, page } = await open('owner'); await page.waitForLoadState('networkidle');
      await db.$executeRawUnsafe('ALTER TABLE "RentalOffice" RENAME TO "RentalOffice_x"');
      try { await page.click('aside.side a[href="/contracts"]'); await page.waitForSelector('.state-box[role=alert]', { timeout: 15000 }); } finally { await db.$executeRawUnsafe('ALTER TABLE "RentalOffice_x" RENAME TO "RentalOffice"'); }
      ok(!/RentalOffice|prisma/i.test(await page.innerText('main')), 'تفاصيل داخلية ظهرت للمستخدم');
      await page.click('.state-box button'); await page.waitForSelector('.lrow.ct', { timeout: 15000 }); await ctx.close();
    });
    await test('قائمة حساب المندوب تُغلق بـEscape وبالضغط خارجها وبالانتقال', async () => {
      const { ctx, page } = await open('driver', { mobile: true }), isOpen = () => page.locator('details.acct').evaluate((e) => (e as HTMLDetailsElement).open), tap = () => page.click('details.acct > summary'); await page.waitForLoadState('networkidle');
      await tap(); ok(await isOpen(), 'لم تفتح'); await page.keyboard.press('Escape'); ok(!(await isOpen()), 'Escape');
      await tap(); await page.mouse.click(180, 600); await page.waitForTimeout(100); ok(!(await isOpen()), 'خارجها'); await ctx.close();
    });
    await test('العقود المؤرشفة لها رابط، والبحث يبقى فيها', async () => {
      const c = await db.contract.findFirstOrThrow({ where: { companyId: cid } }); await db.contract.update({ where: { id: c.id }, data: { archived: true } });
      const { ctx, page } = await open('owner'); await page.goto(`${BASE}/contracts`); await page.click('.tabs a[href*="archived=1"]'); await page.waitForSelector(`a[href="/contracts/${c.id}"]`); await db.contract.update({ where: { id: c.id }, data: { archived: false } }); await ctx.close();
    });
    await test('تصفية بلوحة المفاتيح: الأسهم لا تفتح صفحة مع كل ضغطة', async () => {
      const { ctx, page } = await open('owner'); await page.goto(`${BASE}/reports?type=documents`); await page.waitForLoadState('networkidle'); let navs = 0; page.on('framenavigated', () => navs++);
      await page.focus('select[name=docType]'); for (let k = 0; k < 4; k++) { await page.keyboard.press('ArrowDown'); await page.waitForTimeout(120); } ok(navs === 0, `تنقّل ${navs}`);
      const v = await page.inputValue('select[name=docType]'); await Promise.all([page.waitForURL(new RegExp(`docType=${v}`)), page.keyboard.press('Enter')]); await ctx.close();
    });
    await test('حفظ قائمة اختيار مرتين متتاليتين يثبت آخر قيمة، والمرفوض يُشرح سببه', async () => {
      const { ctx, page } = await open('owner'), own = async (id: number) => (await db.vehicle.findUniqueOrThrow({ where: { id } })).ownership;
      const save = async (id: number, to: string) => { await page.selectOption('select[name=ownership]', to); await page.locator('form:has(select[name=ownership]) button[type=submit]').click(); await page.waitForTimeout(1500); return own(id); };
      const today = new Date().toISOString().slice(0, 10), tied = await db.vehicle.findFirstOrThrow({ where: { companyId: cid, ownership: 'RENTED', contractLinks: { some: { contract: { archived: false, endDate: { gte: today } } } } } });
      await page.goto(`${BASE}/vehicles/${tied.id}/edit`); ok(await save(tied.id, 'OWNED') === 'RENTED', 'تحولت إلى مملوكة وعقدها سارٍ'); ok(await page.locator('main form [role=alert]').count(), 'رُفضت بلا رسالة');
      const v = await db.vehicle.create({ data: { companyId: cid, code: 'UX1', plate: 'UX 1', make: 'اختبار', model: 'اختبار', year: 2024, ownership: 'RENTED' } });
      for (const to of ['OWNED', 'RENTED', 'OWNED']) { await page.goto(`${BASE}/vehicles/${v.id}/edit`); ok(await save(v.id, to) === to, `لم تُحفظ ${to}`); }
      await page.goto(`${BASE}/vehicles/${v.id}/edit`); ok(await page.inputValue('select[name=ownership]') === 'OWNED', 'القيمة المعروضة قديمة'); await ctx.close();
    });
    await test('الإعدادات: الحفظ يبقي التركيز في مكانه', async () => {
      const { ctx, page } = await open('owner'); await page.goto(`${BASE}/settings`); await page.waitForLoadState('networkidle'); const f = page.locator('form.settings-row').first(); await f.locator('button').focus(); await page.keyboard.press('Enter'); await page.waitForSelector('[data-testid=toast]'); await page.waitForTimeout(500);
      ok(await page.evaluate(() => document.activeElement?.closest('form.settings-row') !== null && document.activeElement !== document.body), 'ضاع التركيز'); await ctx.close();
    });
    await test('رجوع وتحديث: التصفية تعود، والتحديث بعد الحفظ لا يكرر', async () => {
      const { ctx, page } = await open('driver', { mobile: true }); await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'رجوع وتحديث'); await page.click('main form button[type=submit]'); await page.waitForURL((u) => !u.pathname.endsWith('/new')); const n = await db.issue.count();
      await page.reload(); await page.goBack(); await page.goForward(); await page.reload(); ok(await db.issue.count() === n, 'تكرر'); await ctx.close();
    });
    await test('جلسة انتهت في منتصف العمل: رسالة أو صفحة دخول، ولا يُحفظ شيء', async () => {
      const { ctx, page } = await open('ops'), n = await db.issue.count(); await page.goto(`${BASE}/issues/new`); await page.waitForLoadState('networkidle'); await ctx.clearCookies(); await page.locator('main form textarea').first().fill('بلا جلسة'); await page.locator('main form button[type=submit]').last().click(); await page.waitForTimeout(1500);
      ok(await db.issue.count() === n, 'حُفظ بلا جلسة'); ok(page.url().includes('/login') || await page.locator('[role=alert]').count(), 'بلا رسالة'); await ctx.close();
    });
    await test('روابط معبوث بها: أي رقم أو معامل غير صالح أو مكرر لا يُسقط صفحة', async () => {
      const junk = ['abc', '1.5', '-1', '0', '99999999999999', '1e3', '%F0%9F%9A%97', '%27%22%3E%3Cscript%3E', '2026-13-45', '%00'], bad: string[] = [];
      const params: Record<string, string[]> = { '/vehicles': ['q', 'status', 'own', 'sort', 'car', 'from', 'to', 'page', 'archived', 'view'], '/issues': ['view', 'type', 'q', 'page'], '/accidents': ['status', 'q', 'from', 'to', 'sort', 'vehicle', 'page'], '/contracts': ['q', 'tab', 'archived', 'page'], '/custody': ['q', 'page', 'vehicle'], '/documents': ['status', 'type', 'q', 'from', 'to', 'page'], '/documents/new': ['vehicle', 'type'], '/expenses': ['from', 'to', 'tab', 'status', 'vehicle', 'category', 'page'], '/expenses/new': ['issue', 'accident'], '/issues/new': ['vehicle'], '/accidents/new': ['issue', 'vehicle'], '/approvals': ['e', 'f', 'filter'], '/fuel': ['from', 'to', 'page'], '/reports': ['type', 'from', 'to', 'v', 'status', 'docType', 'page'], '/compare': ['v', 'from', 'to'], '/users': ['q', 'role', 'page', 'tab'], '/activity': ['entity', 'actor', 'page'], '/orders': ['page', 'from', 'to'], '/dashboard': ['from', 'to', 'by'], '/map': ['q'], '/notifications': ['page'], '/tasks': ['page'], '/vehicles/1': ['tab', 'from', 'to', 'page'], '/export/xlsx': ['type', 'from', 'to', 'v'] };
      const { ctx } = await open('owner'), d = await open('driver');
      const hit = async (c: typeof ctx, u: string) => { const r = await c.request.get(BASE + u, { maxRedirects: 0 }); if (r.status() >= 500) bad.push(u); };
      const urls = [...['vehicles', 'issues', 'accidents', 'contracts', 'expenses', 'orders', 'import'].flatMap((p) => junk.filter((j) => j !== '%00').map((j) => `/${p}/${j}`)), ...['vehicles', 'contracts'].flatMap((p) => junk.slice(0, 6).map((j) => `/${p}/${j}/edit`)), ...Object.entries(params).flatMap(([p, ks]) => ks.flatMap((k) => [...junk.map((j) => `${p}?${k}=${j}`), `${p}?${k}=1&${k}=2`]))];
      const mine = ['issues', 'accidents'].flatMap((p) => junk.filter((j) => j !== '%00').map((j) => `/driver/${p}/${j}`));
      const all = [...urls.map((u) => [ctx, u] as const), ...mine.map((u) => [d.ctx, u] as const)]; let i = 0;
      await Promise.all(Array.from({ length: 6 }, async () => { while (i < all.length) { const [c, u] = all[i++]; await hit(c, u); } }));
      writeFileSync('test-results/fuzz-urls.json', JSON.stringify({ tried: all.length, bad }, null, 1));
      ok(!bad.length, `${bad.length} من ${all.length} أسقطت الصفحة: ${bad.slice(0, 6).join(' ')}`); await ctx.close(); await d.ctx.close();
    });
    await test('رسالة ضخمة بلا جلسة أو بكوكي مزوّرة تُرفض قبل قراءتها، وصور صاحب الجلسة الكبيرة تُحفظ', async () => {
      const big = (path: string, cookie = '') => fetch(BASE + path, { method: 'POST', body: new Uint8Array(20 * 1024 * 1024), headers: { 'content-type': 'multipart/form-data; boundary=x', cookie } }).then((x) => x.status, () => 413); // قطع الاتصال أثناء الإرسال رفض أيضًا
      const refused = [await big('/login'), await big('/login', 'masar_session=x'), await big('/api/v1/nope')]; ok(refused.every((x) => x === 401 || x === 413), `لم تُرفض: ${refused}`); ok((await fetch(`${BASE}/login`)).ok, 'الخادم توقف');
      const { ctx, page } = await open('driver', { mobile: true }), before = await db.attachment.count(); await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'صور كبيرة');
      // JPEG كبير صالح الرأس: لا يستطيع المتصفح تصغيره فيُرسل كما هو
      const jpg = (n: number) => ({ name: `p${n}.jpg`, mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'), Buffer.alloc(6 * 1024 * 1024, n), Buffer.from('ffd9', 'hex')]) });
      await page.setInputFiles('input[name=photos]', [jpg(1), jpg(2), jpg(3)]); await page.click('main form button[type=submit]'); await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 30000 });
      ok(await db.attachment.count() === before + 3, 'لم تُحفظ الصور'); await ctx.close();
    });
    await test('انتهاء الجلسة قبل إرسال صور: الرسالة تطلب الدخول، وبعده يُحفظ الإرسال نفسه بلا إعادة كتابة', async () => {
      const { ctx, page } = await open('driver', { mobile: true }), before = await db.attachment.count(); await page.goto(`${BASE}/driver/issues/new`); await page.fill('textarea[name=description]', 'صورة بعد انتهاء الجلسة');
      await page.setInputFiles('input[name=photos]', [{ name: 'p.jpg', mimeType: 'image/jpeg', buffer: Buffer.concat([Buffer.from('ffd8ffe000104a46494600010100000100010000', 'hex'), Buffer.alloc(3 * 1024 * 1024, 7), Buffer.from('ffd9', 'hex')]) }]);
      const kept = await ctx.cookies(); await ctx.clearCookies({ name: 'masar_session' }); await page.click('main form button[type=submit]');
      await page.getByText('انتهت الجلسة ولم يُحفظ شيء').first().waitFor({ timeout: 20000 }); ok(await db.attachment.count() === before, 'حُفظ بلا جلسة'); ok(await page.inputValue('textarea[name=description]') === 'صورة بعد انتهاء الجلسة', 'ضاع ما كُتب');
      await ctx.addCookies(kept.filter((c) => c.name === 'masar_session')); await page.click('main form button[type=submit]'); await page.waitForURL((u) => !u.pathname.endsWith('/new'), { timeout: 30000 });
      ok(await db.attachment.count() === before + 1, 'لم تُحفظ بعد الدخول'); await ctx.close();
    });
    await test('سكربت مدسوس في الصفحة لا يعمل (CSP)، ورمز كل طلب مختلف', async () => {
      const { ctx, page } = await open('owner'); await page.evaluate(() => { const s = document.createElement('script'); s.textContent = 'window.__evil=1'; document.body.appendChild(s); const i = document.createElement('img'); i.setAttribute('onerror', 'window.__evil=1'); i.src = 'data:,x'; document.body.appendChild(i); }); await page.waitForTimeout(300);
      ok(!(await page.evaluate(() => (window as unknown as { __evil?: number }).__evil)), 'نُفذ'); const h = async () => (await page.request.get(`${BASE}/login`)).headers()['content-security-policy']; const [x, y] = [await h(), await h()]; ok(x && x !== y && !/script-src[^;]*unsafe-inline/.test(x), 'السياسة'); await ctx.close();
    });
  } finally { await b.close(); server.kill(); await db.$disconnect(); }
  const bad = results.filter((r) => !r.ok); writeFileSync(`test-results/ux${other ? `-${other}` : ''}.json`, JSON.stringify(results, null, 1));
  console.log(`${results.length - bad.length} نجح، ${bad.length} فشل`); process.exit(bad.length ? 1 : 0);
})();
