/**
 * اختبار حمل متدرّج على نسخة الإنتاج المبنية، وعلى نسخة منسوخة من قاعدة الاختبار الكبيرة.
 * التشغيل: npm run build ثم npm run scale:seed ثم npm run test:load
 * الأرقام تصف هذا الجهاز وهذا السيناريو فقط، والمحمّل والخادم على الجهاز نفسه.
 */
import { spawn, execSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sealData } from 'iron-session';
import { PrismaClient } from '@prisma/client';

const PORT = 3102, BASE = `http://127.0.0.1:${PORT}`, SECRET = 'load-test-only-secret-load-test-only-secret';
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const LEVELS = arg('levels', '1,5,10,20,40').split(',').map(Number), SECONDS = Number(arg('seconds', '6'));
const pct = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length * p) / 100))] : 0);
const ms = (n: number) => Math.round(n);

(async () => {
  const root = '.tmp/scale', want = arg('cars', '300');
  const src = readdirSync(root).filter((d) => d.startsWith(`cars-${want}-`) && !d.includes('-run-')).sort().at(-1);
  if (!src) throw new Error(`no dataset for ${want} cars: npm run scale:seed -- --cars=${want}`);
  const dir = path.resolve(root, `${src}-run-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(root, src, 'scale.db'), path.join(dir, 'scale.db'));
  cpSync(path.join(root, src, 'storage'), path.join(dir, 'storage'), { recursive: true });
  const url = `file:${path.join(dir, 'scale.db').replace(/\\/g, '/')}`;
  const db = new PrismaClient({ datasources: { db: { url } } });
  const env = { ...process.env, DATABASE_URL: url, STORAGE_DIR: path.join(dir, 'storage'), SESSION_SECRET: SECRET, NODE_ENV: 'production' as const };
  const server = spawn(process.execPath, ['node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env });
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  const rss = () => { try { return Number(execSync(`powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).WorkingSet64"`).toString().trim()) / 1048576; } catch { return 0; } };
  try {
    for (let i = 0; ; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* لم يبدأ بعد */ } if (i > 60) throw new Error('server did not start\n' + log.slice(-800)); await new Promise((r) => setTimeout(r, 500)); }
    const users = await db.user.findMany({ where: { active: true }, select: { id: true, sessionVersion: true, role: { select: { kind: true } } } });
    const cookie = async (u: (typeof users)[number]) => `masar_session=${await sealData({ uid: u.id, sv: u.sessionVersion }, { password: SECRET })}; masar_lang=ar`;
    const own = await cookie(users.find((u) => u.role.kind === 'OWNER')!), staff = await Promise.all(users.filter((u) => u.role.kind === 'STAFF').map(cookie)), drv = await Promise.all(users.filter((u) => u.role.kind === 'DRIVER').slice(0, 120).map(cookie));
    const vid = (await db.vehicle.findMany({ select: { id: true } })).map((v) => v.id), aid = (await db.accident.findMany({ select: { id: true } })).map((a) => a.id), file = (await db.attachment.findMany({ select: { id: true }, take: 200 })).map((a) => a.id);
    const any = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    const hit = async (p: string, c: string) => { const t = performance.now(); const r = await fetch(BASE + p, { headers: { cookie: c }, redirect: 'manual' }); const b = await r.arrayBuffer(); return { ms: performance.now() - t, ok: r.status === 200, status: r.status, kb: b.byteLength / 1024 }; };

    // 1) كل صفحة وحدها، مستخدم واحد
    const pages: [string, string, string][] = [['الرئيسية', '/dashboard', own], ['المهام', '/tasks', own], ['السيارات', '/vehicles', own], ['السيارات: بحث', '/vehicles?q=25', own], ['ملف سيارة', `/vehicles/${vid[10]}`, own], ['وثائق سيارة', `/vehicles/${vid[10]}?tab=documents`, own], ['العهد', '/custody', own], ['البلاغات', '/issues', own], ['الحوادث', '/accidents', own], ['حادث', `/accidents/${aid[3]}`, own], ['الوثائق', '/documents', own], ['الوثائق: منتهية', '/documents?status=EXPIRED', own], ['العقود', '/contracts', own], ['المصاريف', '/expenses', own], ['الاعتماد', '/approvals', own], ['الوقود', '/fuel', own], ['المستخدمون', '/users', own], ['تقرير التكاليف', '/reports?type=costs', own], ['تقرير الحوادث', '/reports?type=accidents', own], ['الربط', '/integrations', own], ['المندوب: سيارتي', '/driver', drv[20]], ['تنزيل مرفق', `/api/files/${file[0]}`, own], ['Excel الوثائق', '/api/export?type=documents&format=xlsx', own], ['Excel التكاليف', '/api/export?type=costs&format=xlsx', own]];
    const single = [];
    for (const [name, p, c] of pages) { const xs = []; await hit(p, c); for (let k = 0; k < 5; k++) xs.push(await hit(p, c)); single.push({ name, p50: ms(pct(xs.map((x) => x.ms), 50)), max: ms(Math.max(...xs.map((x) => x.ms))), kb: ms(xs[0].kb), ok: xs.every((x) => x.ok), status: xs[0].status }); }
    console.table(single);

    // 2) تدرّج: أغلب الطلبات مناديب، وبقية من الإدارة. كل مستخدم افتراضي يرسل الطلب التالي فور انتهاء السابق (أقسى من الاستخدام الطبيعي)
    const mix = () => { const r = Math.random(); if (r < 0.5) return ['/driver', any(drv)] as const; if (r < 0.55) return ['/driver/accidents', any(drv)] as const; const c = r < 0.9 ? any(staff) : own; return [any(['/vehicles', '/custody', '/issues', '/accidents', '/documents', `/vehicles/${any(vid)}`, `/accidents/${any(aid)}`, '/dashboard', `/vehicles?q=${1 + Math.floor(Math.random() * 300)}`, `/vehicles/${any(vid)}?tab=documents`, `/api/files/${any(file)}`]), c] as const; };
    const levels = [];
    for (const n of LEVELS) {
      const end = Date.now() + SECONDS * 1000, all: number[] = [], bad: Record<string, number> = {};
      await Promise.all(Array.from({ length: n }, async () => { while (Date.now() < end) { const [p, c] = mix(); try { const x = await hit(p, c); all.push(x.ms); if (!x.ok) bad[x.status] = (bad[x.status] ?? 0) + 1; } catch { bad.net = (bad.net ?? 0) + 1; } } }));
      levels.push({ users: n, requests: all.length, perSecond: +(all.length / SECONDS).toFixed(1), p50: ms(pct(all, 50)), p95: ms(pct(all, 95)), max: ms(pct(all, 100)), errors: JSON.stringify(bad), serverMB: ms(rss()) });
    }
    console.table(levels);

    // 3) كتابة متزامنة عبر API: حوادث من مناديب مختلفين مع قراءة في الوقت نفسه
    const seal = async (u: (typeof users)[number]) => sealData({ uid: u.id, sv: u.sessionVersion }, { password: SECRET, ttl: 28800 });
    const active = await db.custody.findMany({ where: { status: 'ACTIVE' }, select: { driverId: true }, take: 60 });
    const before = await db.accident.count(), when = new Date(Date.now() + 3 * 3600_000 - 3600_000).toISOString().slice(0, 16);
    const png = Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), Buffer.alloc(1024 * 1024)]);
    const writes = [];
    for (const n of [10, 30, 60]) {
      const part = active.slice(0, n), t = performance.now(), lat: number[] = [];
      const res = await Promise.all(part.map(async (c, i) => { const f = new FormData(); f.set('occurredAt', when); f.set('place', 'مكان اختبار'); f.set('description', 'كتابة متزامنة'); f.set('clientKey', `load-${n}-${i}`); f.append('files', new File([new Uint8Array(png)], 'p.png')); const t1 = performance.now(); const r = await fetch(`${BASE}/api/v1/accidents`, { method: 'POST', headers: { authorization: `Bearer ${await seal(users.find((u) => u.id === c.driverId)!)}` }, body: f }); lat.push(performance.now() - t1); return r.status; }));
      writes.push({ concurrent: n, ok: res.filter((s) => s === 200).length, failed: JSON.stringify(res.filter((s) => s !== 200)), p50: ms(pct(lat, 50)), max: ms(pct(lat, 100)), totalMs: ms(performance.now() - t) });
    }
    console.table(writes);
    const saved = (await db.accident.count()) - before, expected = writes.reduce((a, w) => a + w.ok, 0), numbers = await db.accident.findMany({ select: { number: true } });
    const integrity = { savedEqualsAccepted: saved === expected, uniqueNumbers: new Set(numbers.map((x) => x.number)).size === numbers.length, dbCheck: (await db.$queryRawUnsafe<{ integrity_check: string }[]>('PRAGMA integrity_check'))[0].integrity_check };
    console.log(integrity);
    const out = { at: new Date().toISOString(), synthetic: true, dataset: JSON.parse(readFileSync(path.join(root, src, 'info.json'), 'utf8')).counts, machine: { cpu: os.cpus()[0].model, cores: os.cpus().length, memoryGB: Math.round(os.totalmem() / 1073741824), os: `${os.type()} ${os.release()}`, node: process.version }, secondsPerLevel: SECONDS, single, levels, writes, integrity, dbMB: +(statSync(path.join(dir, 'scale.db')).size / 1048576).toFixed(1) };
    mkdirSync('test-results', { recursive: true });
    writeFileSync(`test-results/load-${want}.json`, JSON.stringify(out, null, 2));
    const errs = log.split('\n').filter((l) => /error|⨯/i.test(l)); if (errs.length) console.log('server log errors:', errs.slice(0, 8));
  } finally { server.kill(); await db.$disconnect(); }
})().catch((e) => { console.error(e); process.exit(1); });
