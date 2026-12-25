/**
 * يبحث عن اختلاف العرض بين الخادم والمتصفح (React #418) تحت ضغط: صفحات كثيرة معًا بمعالج بطيء.
 * إبطاء المعالج في المتصفح يشغل نواة كاملة لكل صفحة حتى وهي فارغة، فالمسارات البطيئة اثنان فقط: أكثر من ذلك يخنق الجهاز والخادم معًا ويفشل الفحص بلا عيب في المنصة.
 * التشغيل بعد البناء: npx tsx tests/e2e/hydrate.ts   (HYDRATE_ROUNDS عدد الجولات)
 */
import { spawn, execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PrismaClient } from '@prisma/client';
import { launch } from './lib';

const PORT = 3107, BASE = `http://localhost:${PORT}`, stamp = Date.now(), ROUNDS = Number(process.env.HYDRATE_ROUNDS ?? 12), LANES = 4;
const DB = `file:${path.resolve('.tmp/e2e', `hydrate-${stamp}.db`).replace(/\\/g, '/')}`;
(async () => {
  mkdirSync('.tmp/e2e', { recursive: true }); mkdirSync('test-results', { recursive: true });
  process.env.STORAGE_DIR = `./.tmp/e2e/storage-hydrate-${stamp}`;
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: DB } });
  const db = new PrismaClient({ datasources: { db: { url: DB } } });
  const { seedDemo } = await import('../../src/server/seed');
  await seedDemo(db, { fixedPasswords: true });
  const order = (await db.orderImport.findFirst())?.id ?? 1;
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { stdio: 'ignore', env: { ...process.env, DATABASE_URL: DB, NODE_ENV: 'production', SESSION_SECRET: 'e2e-hydrate-secret-e2e-hydrate-0001' } });
  try { os.setPriority(server.pid!, os.constants.priority.PRIORITY_HIGH); } catch { /* بلا صلاحية */ }
  const b = await launch();
  const found: { url: string; lane: number; message: string; stack: string }[] = [];
  let visits = 0;
  try {
    for (let i = 0; i < 60; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } await new Promise((r) => setTimeout(r, 500)); }
    const pages = ['/tasks', '/vehicles/1', '/map', `/orders/${order}`, '/dashboard', '/custody', '/documents', '/expenses', '/contracts/1', '/issues', '/reports', '/activity', '/fuel', '/notifications'];
    await Promise.all(Array.from({ length: LANES }, async (_, lane) => {
      const ctx = await b.newContext({ viewport: lane % 2 ? { width: 360, height: 740 } : { width: 1366, height: 860 } }), page = await ctx.newPage();
      await ctx.addCookies([{ name: 'masar_lang', value: lane % 4 < 2 ? 'ar' : 'en', url: BASE }]);
      let cur = '';
      page.on('pageerror', (e) => found.push({ url: cur, lane, message: e.message.slice(0, 300), stack: (e.stack ?? '').slice(0, 1200) }));
      await page.goto(`${BASE}/login`); await page.fill('input[name=phone]', '0500000001'); await page.fill('input[name=password]', 'Test-owner-1234');
      await Promise.all([page.waitForURL((u) => u.pathname === '/dashboard'), page.click('form:has(input[name=password]) button[type=submit]')]);
      const cdp = await ctx.newCDPSession(page);
      if (lane >= LANES / 2) { await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 }); await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 150, downloadThroughput: 90_000, uploadThroughput: 40_000 }); }
      for (let r = 0; r < ROUNDS; r++) for (let k = 0; k < pages.length; k++) { cur = pages[(k + lane) % pages.length]; visits++; await page.goto(BASE + cur, { waitUntil: 'load', timeout: 60000 }).catch((e: Error) => found.push({ url: cur, lane, message: `goto: ${e.message.slice(0, 200)}`, stack: '' })); await page.waitForTimeout(lane >= LANES / 2 ? 350 : 80); }
      await ctx.close();
    }));
  } finally { await b.close(); server.kill(); await db.$disconnect(); }
  writeFileSync('test-results/hydrate.json', JSON.stringify({ visits, found }, null, 1));
  console.log(`${visits} زيارة، ${found.length} خطأ`); for (const f of found.slice(0, 10)) console.log(f.lane, f.url, f.message);
  process.exit(found.length ? 1 : 0);
})();
