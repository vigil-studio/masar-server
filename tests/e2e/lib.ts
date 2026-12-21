import { readFileSync, existsSync } from 'node:fs';
import { chromium, type Browser, type BrowserContext, type Page } from 'playwright-core';
import path from 'node:path';

export const BASE = process.env.E2E_BASE ?? 'http://localhost:3100';

/** يقرأ الحسابات التجريبية من الملف المحلي (لا تُطبع كلمات المرور). */
export function accounts() {
  const f = path.resolve('demo-accounts.local.txt');
  if (!existsSync(f)) throw new Error('demo-accounts.local.txt غير موجود — شغّل npm run setup أولًا');
  const rows = readFileSync(f, 'utf8').split(/\r?\n/).map((l) => l.split('\t')).filter((r) => r.length >= 4 && /^05\d{8}$/.test(r[2]));
  const by = (phone: string) => { const r = rows.find((x) => x[2] === phone); if (!r) throw new Error(`no account ${phone}`); return { phone, password: r[3] }; };
  return { owner: by('0500000001'), ops: by('0500000002'), d1012: by('0500000011'), d1015: by('0500000012'), d1023: by('0500000016') };
}

export function chromePath() {
  const local = process.env.LOCALAPPDATA ?? '';
  const cands = [
    process.env.CHROME_PATH,
    path.join(local, 'ms-playwright', 'chromium-1248', 'chrome-win64', 'chrome.exe'),
    'C:/Program Files/Google/Chrome/Application/chrome.exe',
    'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  ].filter(Boolean) as string[];
  const p = cands.find((c) => existsSync(c));
  if (!p) throw new Error('No Chromium/Chrome/Edge found. Set CHROME_PATH.');
  return p;
}

export async function launch(): Promise<Browser> {
  const local = process.env.LOCALAPPDATA ?? '';
  const tries: (() => Promise<Browser>)[] = [
    () => chromium.launch({ executablePath: chromePath(), headless: true }),
    () => chromium.launch({ channel: 'msedge', headless: true }),
    () => chromium.launch({ executablePath: path.join(local, 'ms-playwright', 'chromium_headless_shell-1248', 'chrome-headless-shell-win64', 'chrome-headless-shell.exe'), headless: true }),
  ];
  let last: unknown;
  for (const t of tries) { try { return await t(); } catch (e) { last = e; } }
  throw last;
}

export type Watched = { page: Page; ctx: BrowserContext; errors: string[] };
export async function newPage(b: Browser, opts: { mobile?: boolean; lang?: 'ar' | 'en' } = {}): Promise<Watched> {
  const ctx = await b.newContext(opts.mobile ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true } : { viewport: { width: 1366, height: 860 } });
  if (opts.lang) await ctx.addCookies([{ name: 'masar_lang', value: opts.lang, url: BASE }]);
  const page = await ctx.newPage();
  const errors: string[] = [];
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon|tile\.openstreetmap/.test(m.text())) errors.push(`console: ${m.text().slice(0, 300)}`); });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message.slice(0, 300)}`));
  return { page, ctx, errors };
}

export async function login(p: Page, acc: { phone: string; password: string }) {
  await p.goto(`${BASE}/login`);
  await p.fill('input[name=phone]', acc.phone);
  await p.fill('input[name=password]', acc.password);
  await Promise.all([p.waitForURL((u) => !u.pathname.startsWith('/login'), { timeout: 20000 }), p.click('form:has(input[name=password]) button[type=submit]')]);
}

export async function overflowX(p: Page) {
  return p.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
}
