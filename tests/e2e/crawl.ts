/**
 * فاحص الصفحات: يفتح كل صفحة لكل دور بثلاثة مقاسات ولغتين، ويسجّل ما يراه المستخدم خطأً:
 * أخطاء المتصفح، حالة الصفحة، التمرير الأفقي، عناصر تخرج عن الشاشة، أزرار لمس صغيرة،
 * حقول بلا اسم، أزرار بلا اسم، نص عربي في الواجهة الإنجليزية، NaN/undefined ظاهرة.
 * قاعدة مستقلة ومنفذ 3105. التشغيل: npm run build ثم npm run test:e2e:crawl
 * خيارات: CRAWL_SHOTS=1 يلتقط صورة لكل صفحة. CRAWL_ONLY=owner يقصر الفحص على دور.
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { launch } from './lib';
import type { Page } from 'playwright-core';

const PORT = 3105, BASE = `http://localhost:${PORT}`, OUT = path.resolve('test-results'), stamp = new Date().toISOString().replace(/[:.]/g, '-');
const DB = `file:${path.resolve('.tmp/e2e', `crawl-${stamp}.db`).replace(/\\/g, '/')}`;
const SHOTS = process.env.CRAWL_SHOTS === '1', ONLY = process.env.CRAWL_ONLY;
const VIEWS = [
  { key: 'phone', viewport: { width: 360, height: 740 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true },
  { key: 'tablet', viewport: { width: 768, height: 1024 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true },
  { key: 'desktop', viewport: { width: 1366, height: 860 } },
] as const;
/** صفحات بلا صلاحية لمسؤول التشغيل الافتراضي: الصحيح أن تُرد 404 لا أن تُفتح */
const OPS_DENIED = /^\/(approvals|settings|activity|contracts\/new|contracts\/\d+\/edit)$/;
type Problem = { role: string; lang: string; view: string; url: string; kind: string; detail: string };
const problems: Problem[] = [];
let visited = 0;

/** يُشغَّل داخل الصفحة: يجمع ما يخالف القواعد بلا تغيير في الصفحة */
function probe(arg: { lang: string; touch: boolean }) {
  const out: { kind: string; detail: string }[] = [];
  const vw = document.documentElement.clientWidth;
  const vis = (e: Element) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0.01; };
  const name = (e: Element) => `${e.tagName.toLowerCase()}${e.id ? '#' + e.id : ''}${e.className && typeof e.className === 'string' ? '.' + e.className.trim().split(/\s+/).slice(0, 2).join('.') : ''}`;
  const sx = document.documentElement.scrollWidth - vw;
  if (sx > 1) out.push({ kind: 'overflow-x', detail: `${sx}px` });
  // عناصر تخرج عن الشاشة أفقيًا (خارج حاوية قابلة للتمرير)
  const scrollParent = (e: Element) => { for (let p = e.parentElement; p; p = p.parentElement) { const o = getComputedStyle(p).overflowX; if ((o === 'auto' || o === 'scroll' || o === 'hidden' || o === 'clip') && p !== document.documentElement && p !== document.body) return true; } return false; };
  const seen = new Set<string>();
  for (const e of Array.from(document.querySelectorAll('main *, header *, nav *'))) {
    if (!vis(e)) continue;
    const r = e.getBoundingClientRect();
    if ((r.right > vw + 2 || r.left < -2) && !scrollParent(e) && getComputedStyle(e).position !== 'fixed') { const n = name(e); if (!seen.has(n)) { seen.add(n); out.push({ kind: 'off-screen', detail: `${n} ${Math.round(r.left)}..${Math.round(r.right)} of ${vw}` }); } }
  }
  // نص مقصوص داخل زر أو شارة
  for (const e of Array.from(document.querySelectorAll('button, a.btn, .badge, .chip, th, .tab span'))) {
    if (!vis(e)) continue;
    const s = getComputedStyle(e);
    if (e.scrollWidth > e.clientWidth + 2 && s.textOverflow !== 'ellipsis' && (s.overflowX === 'hidden' || s.overflowX === 'clip')) out.push({ kind: 'clipped-text', detail: `${name(e)} «${(e.textContent ?? '').trim().slice(0, 40)}»` });
  }
  // أهداف اللمس
  if (arg.touch) {
    const small = new Map<string, number>();
    for (const e of Array.from(document.querySelectorAll('a[href], button, summary, select, input:not([type=hidden]), textarea, [role=button]'))) {
      if (!vis(e)) continue;
      const t = (e as HTMLInputElement).type;
      let r = e.getBoundingClientRect();
      if (t === 'checkbox' || t === 'radio') { const l = e.closest('label'); if (l) r = l.getBoundingClientRect(); }
      // رابط داخل سطر نص: لا يُحسب (استثناء WCAG للروابط المضمّنة)
      if (e.tagName === 'A' && getComputedStyle(e).display === 'inline' && (e.parentElement?.textContent ?? '').trim().length > (e.textContent ?? '').trim().length + 12) continue;
      if (r.height < 40 || r.width < 40) { const n = name(e); small.set(n, Math.min(small.get(n) ?? 999, Math.round(Math.min(r.height, r.width)))); }
    }
    for (const [n, px] of small) out.push({ kind: 'small-touch', detail: `${n} ${px}px` });
  }
  // حقول بلا اسم مقروء
  for (const e of Array.from(document.querySelectorAll('input:not([type=hidden]):not([type=submit]), select, textarea'))) {
    if (!vis(e)) continue;
    const i = e as HTMLInputElement;
    const labelled = !!(i.labels && i.labels.length) || i.getAttribute('aria-label') || i.getAttribute('aria-labelledby') || i.title;
    if (!labelled) out.push({ kind: 'no-label', detail: `${name(e)}[name=${i.name}]` });
  }
  for (const e of Array.from(document.querySelectorAll('button, a[href], summary'))) {
    if (!vis(e)) continue;
    const txt = (e.textContent ?? '').trim() || e.getAttribute('aria-label') || e.getAttribute('title') || (e.querySelector('img[alt]') as HTMLImageElement | null)?.alt;
    if (!txt) out.push({ kind: 'no-name', detail: name(e) });
  }
  for (const e of Array.from(document.querySelectorAll('img'))) if (!e.hasAttribute('alt')) out.push({ kind: 'img-no-alt', detail: (e as HTMLImageElement).src.slice(-50) });
  const ids = new Map<string, number>();
  for (const e of Array.from(document.querySelectorAll('[id]'))) ids.set(e.id, (ids.get(e.id) ?? 0) + 1);
  for (const [id, n] of ids) if (n > 1 && id) out.push({ kind: 'dup-id', detail: `${id} ×${n}` });
  // نص ظاهر معيب
  const text = (document.querySelector('main') as HTMLElement | null)?.innerText ?? document.body.innerText;
  const bad = text.match(/\b(NaN|undefined|Infinity|\[object Object\]|null)\b/g);
  if (bad) out.push({ kind: 'bad-text', detail: Array.from(new Set(bad)).join(',') });
  if (arg.lang === 'en') {
    // نص عربي في عناصر الواجهة (لا في البيانات): العناوين والأزرار والتسميات ورؤوس الجداول
    const ar = new Set<string>();
    for (const e of Array.from(document.querySelectorAll('h1, h2, h3, button, label, th, summary, .btn, legend, nav a, .muted, .small, option, [placeholder]'))) {
      if (!vis(e) && e.tagName !== 'OPTION') continue;
      if (e.closest('[data-user-text], td, .lang, .who, .side-ws')) continue;
      const own = Array.from(e.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent ?? '').join(' ') + ' ' + (e.getAttribute('placeholder') ?? '');
      if (/[\u0600-\u06FF]{2,}/.test(own) && !/العربية/.test(own)) ar.add(`${e.tagName.toLowerCase()}: ${own.trim().slice(0, 50)}`);
    }
    for (const a of ar) out.push({ kind: 'arabic-in-en', detail: a });
    if (document.documentElement.dir !== 'ltr') out.push({ kind: 'dir', detail: `html dir=${document.documentElement.dir} in en` });
  } else if (document.documentElement.dir !== 'rtl') out.push({ kind: 'dir', detail: `html dir=${document.documentElement.dir} in ar` });
  if (!document.title.trim()) out.push({ kind: 'no-title', detail: '' });
  if (document.querySelectorAll('h1').length !== 1) out.push({ kind: 'h1-count', detail: String(document.querySelectorAll('h1').length) });
  return out;
}

(async () => {
  for (const d of ['screens/crawl']) mkdirSync(path.join(OUT, d), { recursive: true });
  mkdirSync('.tmp/e2e', { recursive: true });
  process.env.STORAGE_DIR = `./.tmp/e2e/storage-crawl-${stamp}`;
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: DB } });
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  const { seedDemo } = await import('../../src/server/seed');
  await seedDemo(db, { fixedPasswords: true });
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env: { ...process.env, DATABASE_URL: DB, NODE_ENV: 'production', SESSION_SECRET: 'e2e-crawl-secret-e2e-crawl-secret-0001' } });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 500)); }
  const one = async <T extends { id: number }>(q: Promise<T | null>) => (await q)?.id ?? 0;
  const ids = {
    vehicle: await one(db.vehicle.findFirst({ where: { code: '12' } })), contract: await one(db.contract.findFirst()), expense: await one(db.expense.findFirst()),
    issue: await one(db.issue.findFirst()), accident: await one(db.accident.findFirst()), order: await one(db.orderImport.findFirst()),
  };
  const dIssue = await db.issue.findFirst({ where: { reporter: { phone: '0500000011' } } });
  const dAcc = await db.accident.findFirst({ where: { driver: { phone: '0500000011' } } });
  const staff = [
    '/dashboard', '/tasks', '/vehicles', '/vehicles/new', `/vehicles/${ids.vehicle}`, `/vehicles/${ids.vehicle}?tab=costs`, `/vehicles/${ids.vehicle}?tab=documents`, `/vehicles/${ids.vehicle}?tab=custody`, `/vehicles/${ids.vehicle}?tab=issues`, `/vehicles/${ids.vehicle}/edit`,
    '/custody', '/documents', `/documents/new?vehicle=${ids.vehicle}`, '/map', '/contracts', '/contracts/new', `/contracts/${ids.contract}`, `/contracts/${ids.contract}/edit`,
    '/issues', '/issues/new', `/issues/${ids.issue}`, '/accidents', '/accidents/new', `/accidents/${ids.accident}`,
    '/approvals', '/expenses', '/expenses/new', `/expenses/${ids.expense}`, '/fuel', '/reports', '/compare', '/orders', ...(ids.order ? [`/orders/${ids.order}`] : []),
    '/notifications', '/import', '/integrations', '/users', '/settings', '/activity', '/change-password', '/vehicles/999999', '/no-such-page',
  ];
  const driver = ['/driver', '/driver/history', '/driver/issues', '/driver/issues/new', ...(dIssue ? [`/driver/issues/${dIssue.id}`] : []), '/driver/accidents', '/driver/accidents/new', ...(dAcc ? [`/driver/accidents/${dAcc.id}`] : []), '/change-password', '/dashboard', '/driver/issues/999999'];
  const roles = [
    { key: 'owner', phone: '0500000001', label: 'owner', pages: staff },
    { key: 'ops', phone: '0500000002', label: 'ops', pages: staff },
    { key: 'driver', phone: '0500000011', label: 'D-1012', pages: driver },
    { key: 'guest', phone: '', label: '', pages: ['/login', '/', '/dashboard', '/driver'] },
  ].filter((r) => !ONLY || r.key === ONLY);
  const b = await launch();
  const note = (p: Omit<Problem, 'kind' | 'detail'>, kind: string, detail: string) => problems.push({ ...p, kind, detail });
  try {
    for (const role of roles) for (const lang of ['ar', 'en'] as const) {
      await Promise.all(VIEWS.map(async (view) => {
        const { key, ...opts } = view;
        const ctx = await b.newContext(opts);
        await ctx.addCookies([{ name: 'masar_lang', value: lang, url: BASE }]);
        // tsx يضيف نداء __name داخل الدوال، وهو غير معرّف في المتصفح
        await ctx.addInitScript('globalThis.__name = (f) => f');
        const page: Page = await ctx.newPage();
        let cur = '';
        const at = () => ({ role: role.key, lang, view: key, url: cur });
        page.on('console', (m) => { if (m.type() === 'error' && !/tile\.openstreetmap|net::ERR|Failed to load resource: the server responded with a status of 404/.test(m.text())) note(at(), 'console', m.text().slice(0, 240)); });
        page.on('pageerror', (e) => note(at(), 'pageerror', e.message.slice(0, 240)));
        page.on('response', (r) => { if (r.status() >= 500) note(at(), 'http-5xx', `${r.status()} ${r.url().replace(BASE, '')}`); });
        if (role.phone) {
          await page.goto(`${BASE}/login`); await page.fill('input[name=phone]', role.phone); await page.fill('input[name=password]', `Test-${role.label}-1234`);
          await Promise.all([page.waitForURL((u) => !u.pathname.startsWith('/login') && u.pathname !== '/'), page.click('form:has(input[name=password]) button[type=submit]')]);
        }
        for (const u of role.pages) {
          cur = u; visited++;
          try {
            const res = await page.goto(BASE + u, { waitUntil: 'networkidle', timeout: 30000 });
            const status = res?.status() ?? 0;
            const expect404 = /999999|no-such-page/.test(u) || (role.key === 'ops' && OPS_DENIED.test(u));
            if (expect404 ? status !== 404 : status >= 400) note(at(), 'status', `${status} (final ${new URL(page.url()).pathname})`);
            await page.waitForTimeout(120);
            for (const f of await page.evaluate(probe, { lang, touch: key !== 'desktop' })) note(at(), f.kind, f.detail);
            if (SHOTS) await page.screenshot({ path: path.join(OUT, 'screens/crawl', `${role.key}-${lang}-${key}-${u.replace(/[^a-z0-9]+/gi, '_').slice(0, 60)}.png`), fullPage: true });
          } catch (e) { note(at(), 'crash', e instanceof Error ? e.message.slice(0, 200) : String(e)); }
        }
        await ctx.close();
      }));
    }
  } finally {
    await b.close(); server.kill(); await db.$disconnect();
  }
  if (/Error|error/.test(log)) problems.push({ role: '-', lang: '-', view: '-', url: '-', kind: 'server-log', detail: log.split('\n').filter((l) => /error/i.test(l)).slice(0, 12).join(' | ').slice(0, 1500) });
  // تجميع: المشكلة نفسها في صفحات كثيرة تُعرض مرة مع عدّها
  const groups = new Map<string, { n: number; where: Set<string> }>();
  for (const p of problems) { const k = `${p.kind} :: ${p.detail}`; const g = groups.get(k) ?? { n: 0, where: new Set<string>() }; g.n++; g.where.add(`${p.role}/${p.lang}/${p.view} ${p.url}`); groups.set(k, g); }
  const summary = [...groups].sort((a, b) => b[1].n - a[1].n).map(([k, g]) => ({ problem: k, count: g.n, examples: [...g.where].slice(0, 4) }));
  writeFileSync(path.join(OUT, 'crawl.json'), JSON.stringify({ visited, problems: problems.length, distinct: summary.length, summary }, null, 1));
  const byKind = new Map<string, number>(); for (const p of problems) byKind.set(p.kind, (byKind.get(p.kind) ?? 0) + 1);
  console.log(`visited ${visited} page views, ${problems.length} problems, ${summary.length} distinct`);
  console.log([...byKind].map(([k, n]) => `${k}=${n}`).join('  '));
  for (const s of summary.slice(0, 60)) console.log(`- [${s.count}] ${s.problem}\n    ${s.examples[0]}`);
  // يفشل على ما يكسر الاستخدام فقط؛ الباقي يُقرأ من التقرير
  const hard = problems.filter((p) => ['console', 'pageerror', 'http-5xx', 'status', 'crash', 'overflow-x', 'bad-text', 'dir'].includes(p.kind));
  process.exit(hard.length ? 1 : 0);
})();
