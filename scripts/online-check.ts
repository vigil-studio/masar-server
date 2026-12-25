/**
 * يفحص نسخة العرض محليًا كما تعمل على الاستضافة: الأمر نفسه، وحد الذاكرة نفسه، والبيانات الصغيرة نفسها.
 * يقيس الذاكرة تحت استخدام عرض معقول (قراءة ورفع وكتابة) ويقارنها بحد الخطة المجانية 512MB.
 * التشغيل بعد npm run online:build: npm run online:check -- --minutes=2 --users=5
 */
import { exec, spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { sealData } from 'iron-session';
import { PrismaClient } from '@prisma/client';

const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const PORT = 3117, BASE = `http://localhost:${PORT}`, SECRET = 'online-check-secret-online-check-secret', LIMIT = 512, MINUTES = Number(arg('minutes', '2')), USERS = Number(arg('users', '5'));
const any = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)], wait = (n: number) => new Promise((r) => setTimeout(r, n));
const pct = (a: number[], p: number) => Math.round([...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length * p) / 100))] ?? 0);

(async () => {
  const server = spawn(process.execPath, ['--max-old-space-size=400', 'scripts/online-start.mjs'], { env: { ...process.env, PORT: String(PORT), SESSION_SECRET: SECRET }, stdio: ['ignore', 'pipe', 'pipe'] });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  const problems: string[] = [];
  try {
    for (let i = 0; ; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* انتظر */ } if (i > 60) throw new Error(`لم يبدأ الخادم\n${log.slice(-500)}`); await wait(500); }
    if (/حلم|HLM/.test(await (await fetch(`${BASE}/login`)).text())) problems.push('اسم جهة في صفحة الدخول');
    const token: Record<string, string> = {}, want = { '0500000001': [200, 200], '0500000002': [200, 200], '0500000011': [200, 403] };
    for (const [phone, [me, docs]] of Object.entries(want)) {
      const r = await fetch(`${BASE}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ phone, password: '0000' }) });
      token[phone] = ((await r.json()) as { token: string }).token; if (!token[phone]) { problems.push(`دخول ${phone}: ${r.status}`); continue; }
      for (const [u, s] of [['me', me], ['documents', docs]] as const) { const x = await fetch(`${BASE}/api/v1/${u}`, { headers: { authorization: `Bearer ${token[phone]}` } }); if (x.status !== s) problems.push(`${phone} ${u}: ${x.status}`); }
    }
    const db = new PrismaClient({ datasources: { db: { url: `file:${path.join(os.tmpdir(), 'masar-online', 'demo.db').replace(/\\/g, '/')}` } } });
    const users = await db.user.findMany({ where: { phone: { in: Object.keys(want) } }, select: { id: true, phone: true, sessionVersion: true } }), vid = (await db.vehicle.findMany({ select: { id: true } })).map((v) => v.id);
    console.log('بيانات العرض:', { vehicles: vid.length, users: await db.user.count(), expenses: await db.expense.count() }); await db.$disconnect();
    const cookie = Object.fromEntries(await Promise.all(users.map(async (u) => [u.phone, `masar_session=${await sealData({ uid: u.id, sv: u.sessionVersion, k: 'web', sid: randomUUID() }, { password: SECRET })}`])));
    const png = new Uint8Array(Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(1024 * 1024)]));
    const mb: number[] = [], times: number[] = [], bad: Record<string, number> = {}; let uploads = 0;
    const sample = () => new Promise<void>((ok) => exec(process.platform === 'win32' ? `powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).WorkingSet64"` : `ps -o rss= -p ${server.pid} | awk '{print $1*1024}'`, (e, o) => { if (!e) mb.push(Math.round(Number(o.trim()) / 1048576)); ok(); }));
    await sample(); const idle = mb[0], end = Date.now() + MINUTES * 60_000;
    const watch = (async () => { while (Date.now() < end) { await sample(); await wait(3000); } })();
    await Promise.all(Array.from({ length: USERS }, async (_, i) => { while (Date.now() < end) {
      const phone = ['0500000001', '0500000002', '0500000011'][i % 3], t = performance.now(), up = Math.random() < 0.05 && phone === '0500000011';
      const f = new FormData(); if (up) { f.set('occurredAt', new Date(Date.now() + 3 * 3600_000 - 60_000).toISOString().slice(0, 16)); f.set('place', 'فحص'); f.set('description', 'فحص نسخة العرض'); f.set('clientKey', `chk-${Date.now()}-${i}`); f.append('files', new File([png], 'p.png')); }
      const p = phone === '0500000011' ? '/driver' : any(['/dashboard', '/vehicles', `/vehicles/${any(vid)}`, '/expenses', '/accidents', '/documents', '/reports', '/orders', '/api/export?type=costs&format=xlsx']);
      try { const r = up ? await fetch(`${BASE}/api/v1/accidents`, { method: 'POST', headers: { authorization: `Bearer ${token[phone]}` }, body: f }) : await fetch(BASE + p, { headers: { cookie: cookie[phone] }, redirect: 'manual' }); await r.arrayBuffer(); times.push(performance.now() - t); if (r.status !== 200) bad[`${up ? 'upload' : p} ${r.status}`] = (bad[`${up ? 'upload' : p} ${r.status}`] ?? 0) + 1; else if (up) uploads++; } catch { bad.network = (bad.network ?? 0) + 1; }
      await wait(500 + Math.random() * 1500);
    } }));
    await watch;
    const peak = Math.max(...mb); if (peak >= LIMIT) problems.push(`الذاكرة ${peak}MB تتجاوز ${LIMIT}MB`); if (Object.keys(bad).length) problems.push(JSON.stringify(bad)); if (server.exitCode !== null) problems.push('توقف الخادم');
    if (/⨯|Error:/.test(log)) problems.push(log.split('\n').filter((l) => /⨯|Error:/.test(l)).slice(0, 3).join(' | '));
    console.log({ minutes: MINUTES, users: USERS, requests: times.length, uploads, p50: pct(times, 50), p95: pct(times, 95), idleMB: idle, peakMB: peak, lastMB: mb.at(-1), limitMB: LIMIT });
  } finally { server.kill(); }
  console.log(problems.length ? `✗ ${problems.join('\n✗ ')}` : '✓ نسخة العرض سليمة ضمن الحد'); process.exit(problems.length ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
