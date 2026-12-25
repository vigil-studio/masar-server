/**
 * اختبار حمل متدرّج على نسخة الإنتاج المبنية، وعلى نسخة منسوخة من قاعدة الاختبار الكبيرة.
 * التشغيل: npm run build ثم npm run scale:seed ثم npm run test:load
 * اختبار متصل يخلط القراءة بالكتابة والرفع: npm run test:load -- --soak=30 (بالدقائق)، ومع --heap=400 يحدّ ذاكرة Node كالاستضافة.
 * الأرقام تصف هذا الجهاز وهذا السيناريو فقط، والمحمّل والخادم على الجهاز نفسه.
 */
import { spawn, exec, execSync } from 'node:child_process';
import { copyFileSync, cpSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { sealData } from 'iron-session';
import { PrismaClient } from '@prisma/client';

const PORT = Number(process.argv.find((a) => a.startsWith('--port='))?.slice(7) ?? 3102), BASE = `http://127.0.0.1:${PORT}`, SECRET = 'load-test-only-secret-load-test-only-secret';
const arg = (k: string, d: string) => process.argv.find((a) => a.startsWith(`--${k}=`))?.split('=')[1] ?? d;
const SOAK = Number(arg('soak', '0')), HEAP = Number(arg('heap', '0')), USERS = Number(arg('users', '20')), TAG = arg('tag', ''), REJECTED = Number(arg('rejected', '0'));
/** النسخة المبنية التي تُقاس فعلًا: معرّف البناء وcommit وقت التشغيل، وهل في الكود تعديل غير محفوظ */
const git = (c: string) => execSync(`git ${c}`).toString().trim();
const build = () => ({ buildId: readFileSync('.next/BUILD_ID', 'utf8').trim(), builtAt: statSync('.next/BUILD_ID').mtime.toISOString(), commit: git('rev-parse HEAD'), uncommitted: git('status --porcelain') !== '' });
const LEVELS = arg('levels', '1,5,10,20,40').split(',').map(Number), SECONDS = Number(arg('seconds', '6'));
const pct = (a: number[], p: number) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor((a.length * p) / 100))] : 0);
const ms = (n: number) => Math.round(n);

type Soak = { ran: ReturnType<typeof build>; db: PrismaClient; server: ReturnType<typeof spawn>; users: { id: number; sessionVersion: number; role: { kind: string } }[]; own: string; staff: string[]; drv: string[]; vid: number[]; aid: number[]; file: number[]; dir: string; want: string; src: string; log: () => string };
/**
 * استخدام متصل: مستخدمون يعملون معًا مع توقف قصير بين الطلبات (0.3 إلى 1.2 ثانية)، ونحو طلب من كل ستة كتابة أو رفع ملف 1MB.
 * يسجل لكل دقيقة: الأزمنة والأخطاء وذاكرة الخادم. وفي النهاية يطابق ما قبله الخادم مع ما في القاعدة وعلى القرص.
 */
async function soak({ ran, db, server, users, own, staff, drv, vid, aid, file, dir, want, src, log }: Soak) {
  const any = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)], start = Date.now(), end = start + SOAK * 60_000;
  const token = new Map<number, string>();
  const bearer = async (id: number) => { if (!token.has(id)) token.set(id, await sealData({ uid: id, sv: users.find((u) => u.id === id)!.sessionVersion, k: 'api', sid: randomUUID() }, { password: SECRET, ttl: 28800 })); return { authorization: `Bearer ${token.get(id)}` }; };
  const holders = (await db.custody.findMany({ where: { status: 'ACTIVE' }, select: { driverId: true } })).map((c) => c.driverId), staffIds = users.filter((u) => u.role.kind === 'STAFF').map((u) => u.id), ownerId = users.find((u) => u.role.kind === 'OWNER')!.id;
  const pending = (await db.expense.findMany({ where: { status: 'PENDING', source: { not: 'FUEL_PROVIDER' } }, select: { id: true } })).map((e) => e.id);
  const count = async () => ({ accidents: await db.accident.count(), documents: await db.vehicleDocument.count(), files: await db.attachment.count(), decided: await db.expense.count({ where: { status: { in: ['APPROVED', 'REJECTED'] } } }) });
  const before = await count(), MB = 1024 * 1024, pad = Buffer.alloc(MB);
  const png = new Uint8Array(Buffer.concat([Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'), pad]));
  type Hit = { op: string; at: number; ms: number; ok: boolean; status: string };
  const hits: Hit[] = [], accepted = { accidents: 0, documents: 0, files: 0, decided: 0 }, created: number[] = [];
  let seq = 0;
  const go = async (op: string, url: string, init: RequestInit, done?: (r: Response) => Promise<void> | void) => {
    const t = performance.now(), at = Date.now();
    try {
      const r = await fetch(BASE + url, { ...init, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
      if (r.ok && done) await done(r); const text = r.ok ? null : (await r.text()).slice(0, 160); if (r.ok && !r.bodyUsed) await r.arrayBuffer();
      hits.push({ op, at, ms: performance.now() - t, ok: r.status === 200, status: r.status === 200 ? '200' : `${r.status} ${text ?? ''}` });
    } catch (e) { hits.push({ op, at, ms: performance.now() - t, ok: false, status: `network ${e instanceof Error ? e.name : ''}` }); }
  };
  const form = (o: Record<string, string>, name: string) => { const f = new FormData(); for (const [k, v] of Object.entries(o)) f.set(k, v); f.append('files', new File([png], name)); return f; };
  const local = (msAgo: number) => new Date(Date.now() + 3 * 3600_000 - msAgo).toISOString().slice(0, 16);
  const page = (op: string, p: string, cookie: string) => go(op, p, { headers: { cookie } });
  const driverTurn = async () => {
    if (Math.random() < 0.12) return go('كتابة: حادث وصورة 1MB', '/api/v1/accidents', { method: 'POST', headers: await bearer(any(holders)), body: form({ occurredAt: local(60_000), place: 'مكان اختبار', description: 'اختبار متصل', clientKey: `soak-${start}-${seq++}` }, 'p.png') }, async (r) => { accepted.accidents++; accepted.files++; created.push(((await r.json()) as { id: number }).id); });
    return Math.random() < 0.85 ? page('قراءة: شاشة المندوب', '/driver', any(drv)) : page('قراءة: حوادث المندوب', '/driver/accidents', any(drv));
  };
  const staffTurn = async (owner: boolean) => {
    const c = owner ? own : any(staff), r = Math.random();
    if (!owner && r < 0.12) return go('كتابة: وثيقة 1MB', '/api/v1/documents', { method: 'POST', headers: await bearer(any(staffIds)), body: form({ vehicleId: String(any(vid)), type: any(['INSURANCE', 'OPERATION_CARD', 'VEHICLE_LICENSE']), expiryDate: '2027-06-30', expiryCalendar: 'GREGORIAN' }, 'd.png') }, () => { accepted.documents++; accepted.files++; });
    if (!owner && r < 0.2 && created.length) return go('كتابة: حالة حادث', `/api/v1/accidents/${created.shift()}/status`, { method: 'POST', headers: { ...(await bearer(any(staffIds))), 'content-type': 'application/json' }, body: JSON.stringify({ status: 'REVIEW' }) });
    if (owner && r < 0.2 && pending.length) return go('كتابة: قرار مصروف', `/api/v1/approvals/expenses/${pending.shift()}`, { method: 'POST', headers: { ...(await bearer(ownerId)), 'content-type': 'application/json' }, body: JSON.stringify({ decision: 'approve', acknowledgeOverrun: true }) }, () => { accepted.decided++; });
    if (r > 0.985) return page('قراءة: تصدير Excel', '/api/export?type=costs&format=xlsx', own);
    const [op, p] = any<[string, string]>([['قراءة: قوائم', '/custody'], ['قراءة: قوائم', '/issues'], ['قراءة: قوائم', '/accidents'], ['قراءة: قوائم', '/documents'], ['قراءة: السيارات', '/vehicles'], ['قراءة: السيارات', `/vehicles?q=${1 + Math.floor(Math.random() * 300)}`], ['قراءة: ملف سيارة', `/vehicles/${any(vid)}`], ['قراءة: ملف سيارة', `/vehicles/${any(vid)}?tab=documents`], ['قراءة: حادث', `/accidents/${any(aid)}`], ['قراءة: الرئيسية', '/dashboard'], ['قراءة: مرفق', `/api/files/${any(file)}`]]);
    return page(op, p, c);
  };
  // قياس الذاكرة بلا إيقاف مولّد الحمل
  const memory: { minute: number; mb: number }[] = [];
  const sample = () => new Promise<void>((ok) => exec(`powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).WorkingSet64"`, (e, out) => { if (!e) memory.push({ minute: +((Date.now() - start) / 60_000).toFixed(2), mb: ms(Number(out.trim()) / MB) }); ok(); }));
  const watch = (async () => { while (Date.now() < end) { await sample(); await new Promise((r) => setTimeout(r, 15_000)); } })();
  // 70% مناديب، والبقية تشغيل ومالك واحد
  await Promise.all(Array.from({ length: USERS }, async (_, i) => { await new Promise((r) => setTimeout(r, i * 100)); while (Date.now() < end) { await (i === 0 ? staffTurn(true) : i <= Math.floor(USERS * 0.3) ? staffTurn(false) : driverTurn()); await new Promise((r) => setTimeout(r, 300 + Math.random() * 900)); } }));
  await watch; await sample();
  const stat = (xs: Hit[]) => ({ requests: xs.length, p50: ms(pct(xs.map((x) => x.ms), 50)), p95: ms(pct(xs.map((x) => x.ms), 95)), p99: ms(pct(xs.map((x) => x.ms), 99)), max: ms(pct(xs.map((x) => x.ms), 100)), errors: xs.filter((x) => !x.ok).length });
  const ops = [...new Set(hits.map((h) => h.op))].sort().map((op) => ({ op, ...stat(hits.filter((h) => h.op === op)) }));
  const minutes = Array.from({ length: Math.ceil(SOAK) }, (_, m) => { const xs = hits.filter((h) => Math.floor((h.at - start) / 60_000) === m), w = memory.filter((x) => Math.floor(x.minute) === m).map((x) => x.mb); return { minute: m + 1, ...stat(xs), serverMB: w.length ? Math.max(...w) : null }; });
  const errors: Record<string, number> = {}; for (const h of hits) if (!h.ok) errors[`${h.op}: ${h.status}`] = (errors[`${h.op}: ${h.status}`] ?? 0) + 1;
  const after = await count(), delta = Object.fromEntries(Object.entries(after).map(([k, v]) => [k, v - before[k as keyof typeof before]]));
  const added = await db.attachment.findMany({ orderBy: { id: 'desc' }, take: accepted.files, select: { storageKey: true, size: true } }), numbers = await db.accident.findMany({ select: { number: true } });
  const missing = added.filter((f) => { try { return statSync(path.join(dir, 'storage', f.storageKey)).size !== f.size; } catch { return true; } }).length;
  const current = await db.vehicleDocument.groupBy({ by: ['vehicleId', 'type'], where: { isCurrent: true, type: { in: ['INSURANCE', 'OPERATION_CARD', 'VEHICLE_LICENSE'] } }, _count: true });
  const integrity = { accepted, saved: delta, match: JSON.stringify(accepted) === JSON.stringify(delta), filesMissingOnDisk: missing, uniqueAccidentNumbers: new Set(numbers.map((x) => x.number)).size === numbers.length, oneCurrentDocumentPerType: current.every((c) => c._count === 1), dbCheck: (await db.$queryRawUnsafe<{ integrity_check: string }[]>('PRAGMA integrity_check'))[0].integrity_check };
  const serverErrors = log().split('\n').filter((l) => /error|⨯/i.test(l)).slice(0, 20), writes = hits.filter((h) => h.op.startsWith('كتابة'));
  const out = { at: new Date(start).toISOString(), build: ran, rejectedRows: REJECTED, synthetic: true, dataset: JSON.parse(readFileSync(path.join(src, 'info.json'), 'utf8')).counts, machine: { cpu: os.cpus()[0].model, memoryGB: Math.round(os.totalmem() / 1073741824), os: `${os.type()} ${os.release()}`, node: process.version }, minutesRun: SOAK, virtualUsers: USERS, heapLimitMB: HEAP || null, total: stat(hits), perSecond: +(hits.length / (SOAK * 60)).toFixed(1), writes: writes.length, uploadsMB: accepted.files, errors, serverErrors, serverExited: server.exitCode, ops, minutes, memory, integrity, dbMB: +(statSync(path.join(dir, 'scale.db')).size / MB).toFixed(1) };
  mkdirSync('test-results', { recursive: true });
  writeFileSync(`test-results/soak-${want}${HEAP ? `-heap${HEAP}` : ''}${TAG ? `-${TAG}` : ''}.json`, JSON.stringify(out, null, 2));
  console.table(ops); console.table(minutes); console.log({ total: out.total, perSecond: out.perSecond, writes: out.writes, errors, serverErrors, integrity });
}

(async () => {
  const root = '.tmp/scale', want = arg('cars', '300'), ran = build();
  const src = readdirSync(root).filter((d) => d.startsWith(`cars-${want}-`) && !d.includes('-run-')).sort().at(-1);
  if (!src) throw new Error(`no dataset for ${want} cars: npm run scale:seed -- --cars=${want}`);
  const dir = path.resolve(root, `${src}-run-${Date.now()}`);
  mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(root, src, 'scale.db'), path.join(dir, 'scale.db'));
  cpSync(path.join(root, src, 'storage'), path.join(dir, 'storage'), { recursive: true });
  const url = `file:${path.join(dir, 'scale.db').replace(/\\/g, '/')}`;
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: url } });
  const db = new PrismaClient({ datasources: { db: { url } } });
  if (REJECTED) {
    // صفوف مرفوضة لمناديب معروفين في أيام مختلفة، ليُقاس حساب أثرها على التكلفة
    const cid = (await db.company.findFirstOrThrow()).id, rows = await db.orderRow.findMany({ select: { sourceName: true, driverCode: true, day: true }, orderBy: { id: 'asc' } }), by = (await db.user.findFirstOrThrow({ where: { role: { kind: 'OWNER' } } })).id;
    const days = rows.map((x) => x.day).sort(), pick = Array.from({ length: REJECTED }, (_, i) => rows[Math.floor((i * rows.length) / REJECTED)]);
    await db.orderImport.create({ data: { companyId: cid, sourceName: rows[0].sourceName, fileName: 'rejected.csv', fileHash: 'load-rejected', periodStart: days[0], periodEnd: days.at(-1)!, status: 'COMMITTED', totalRows: REJECTED, validRows: 0, errorRows: REJECTED, conflictRows: 0, createdById: by, committedAt: new Date(),
      errors: JSON.stringify({ errors: pick.map((x, i) => ({ row: i + 2, ar: 'صف اختبار', en: 'Test row', code: x.driverCode, day: x.day, kind: 'DAILY', ref: null, count: 999 })), conflicts: [] }) } });
  }
  const env = { ...process.env, DATABASE_URL: url, STORAGE_DIR: path.join(dir, 'storage'), SESSION_SECRET: SECRET, NODE_ENV: 'production' as const };
  if (arg('journal', '')) console.log('journal', await db.$queryRawUnsafe(`PRAGMA journal_mode=${arg('journal', '') === 'wal' ? 'WAL' : 'DELETE'}`));
  const server = spawn(process.execPath, [...(HEAP ? [`--max-old-space-size=${HEAP}`] : []), 'node_modules/next/dist/bin/next', 'start', '-p', String(PORT)], { env });
  // برامج الجهاز الأخرى لا تزاحم القياس: أولوية أعلى للخادم والمحمّل فقط
  try { os.setPriority(server.pid!, os.constants.priority.PRIORITY_HIGH); os.setPriority(os.constants.priority.PRIORITY_HIGH); } catch { /* بلا صلاحية: نقيس كما هو */ }
  let log = ''; server.stdout.on('data', (d) => (log += d)); server.stderr.on('data', (d) => (log += d));
  // في عملية جانبية: الانتظار المتزامن هنا كان يوقف كل المستخدمين الافتراضيين ويُحسب بطئًا على الخادم
  let mb = 0, asking = false;
  const ask = () => { if (asking) return; asking = true; exec(`powershell -NoProfile -Command "(Get-Process -Id ${server.pid}).WorkingSet64"`, (_e, out) => { asking = false; mb = Number(out.trim()) / 1048576 || mb; }); };
  const sampler = setInterval(ask, 5000); sampler.unref();
  const rss = () => mb;
  try {
    for (let i = 0; ; i++) { try { if ((await fetch(`${BASE}/login`)).ok) break; } catch { /* لم يبدأ بعد */ } if (i > 60) throw new Error('server did not start\n' + log.slice(-800)); await new Promise((r) => setTimeout(r, 500)); }
    const users = await db.user.findMany({ where: { active: true }, select: { id: true, sessionVersion: true, role: { select: { kind: true } } } });
    const cookie = async (u: (typeof users)[number]) => `masar_session=${await sealData({ uid: u.id, sv: u.sessionVersion, k: 'web', sid: randomUUID() }, { password: SECRET })}; masar_lang=ar`;
    const own = await cookie(users.find((u) => u.role.kind === 'OWNER')!), staff = await Promise.all(users.filter((u) => u.role.kind === 'STAFF').map(cookie)), drv = await Promise.all(users.filter((u) => u.role.kind === 'DRIVER').slice(0, 120).map(cookie));
    const vid = (await db.vehicle.findMany({ select: { id: true } })).map((v) => v.id), aid = (await db.accident.findMany({ select: { id: true } })).map((a) => a.id), file = (await db.attachment.findMany({ select: { id: true }, take: 200 })).map((a) => a.id);
    const any = <T,>(a: T[]) => a[Math.floor(Math.random() * a.length)];
    const hit = async (p: string, c: string) => { const t = performance.now(); const r = await fetch(BASE + p, { headers: { cookie: c }, redirect: 'manual' }); const b = await r.arrayBuffer(); return { ms: performance.now() - t, ok: r.status === 200, status: r.status, kb: b.byteLength / 1024 }; };

    // رد سريع برفض الدخول يبدو أداءً ممتازًا؛ لا نقيس قبل أن تعمل الجلستان
    const probe = [(await hit('/dashboard', own)).ok, (await hit('/driver', drv[0])).ok];
    if (probe.includes(false)) throw new Error('الجلسة المصنوعة للاختبار مرفوضة: صيغتها لا تطابق src/lib/session.ts');
    if (SOAK) { await soak({ ran, db, server, users, own, staff, drv, vid, aid, file, dir, want, src: path.join(root, src), log: () => log }); return; }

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
    const seal = async (u: (typeof users)[number]) => sealData({ uid: u.id, sv: u.sessionVersion, k: 'api', sid: randomUUID() }, { password: SECRET, ttl: 28800 });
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
