/**
 * يولّد بيانات العرض التجريبي للواجهة العامة (masar-web) من منطق الخادم نفسه،
 * على قاعدة جديدة ببيانات مصطنعة فقط. لا يلمس prisma/dev.db.
 * التشغيل: npx tsx --conditions=react-server scripts/export-demo-snapshot.ts <ملف-الإخراج.json>
 */
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

(async () => {
  const out = process.argv[2];
  if (!out) throw new Error('usage: export-demo-snapshot.ts <out.json>');
  mkdirSync('.tmp/snapshot', { recursive: true });
  const db = `file:../.tmp/snapshot/${new Date().toISOString().replace(/[:.]/g, '-')}.db`;
  process.env.DATABASE_URL = db;
  process.env.STORAGE_DIR = './.tmp/snapshot/storage';
  process.env.SESSION_SECRET ??= 'snapshot-only-secret-snapshot-only-secret';
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: { ...process.env, DATABASE_URL: db } });
  const { prisma } = await import('../src/lib/db');
  const { seedDemo } = await import('../src/server/seed');
  await seedDemo(prisma, { fixedPasswords: true });
  const { loadCtx } = await import('../src/lib/auth');
  const api = await import('../src/server/api/data');
  const fl = await import('../src/server/api/fleet');
  const u = (s: string) => new URL(`http://x/${s}`);
  const fleetOps = async (ctx: Parameters<typeof fl.accidents>[0], ids: number[]) => {
    const accidents = await fl.accidents(ctx, u('?size=100'));
    return {
      accidents, accident: Object.fromEntries(await Promise.all(accidents.items.map(async (a) => [a.id, await fl.accident(ctx, a.id)]))),
      ...(ctx.kind === 'DRIVER' ? {} : { documents: await fl.documents(ctx, u('?size=100')), vehicleDocuments: Object.fromEntries(await Promise.all(ids.map(async (id) => [id, await fl.documentsOf(ctx, id)]))), integrations: await fl.integrations(ctx) }),
    };
  };
  const ctxOf = async (phone: string) => {
    const u = await prisma.user.findUniqueOrThrow({ where: { phone } });
    return (await loadCtx(u.id))!;
  };
  // النسخة العامة لا تحمل اسم أي جهة حقيقية أو عميل محتمل: اسم عام للشركة التجريبية
  const PUBLIC_COMPANY = { name: 'شركة توصيل تجريبية — مساحة عرض', nameEn: 'Demo delivery company — demo workspace', isDemo: true };
  const strip = <T extends { user: { phone?: string } }>(m: T) => ({ ...m, user: { ...m.user, phone: undefined }, company: PUBLIC_COMPANY });
  const today = new Date();
  const cur = api.period(new URL('http://x/'));
  const periods = [cur, { from: '2026-11-01', to: '2026-11-30' }];
  const q = (p: { from: string; to: string }) => new URL(`http://x/?from=${p.from}&to=${p.to}`);

  const roles: Record<string, unknown> = {};
  for (const [key, phone] of [['owner', '0500000001'], ['ops', '0500000002']] as const) {
    const ctx = await ctxOf(phone);
    const dashboards: Record<string, unknown> = {};
    const vehicles: Record<string, unknown> = {};
    let ids: number[] = [];
    for (const p of periods) {
      const d = await api.dashboard(ctx, q(p));
      dashboards[`${p.from}_${p.to}`] = d; ids = d.vehicles.map((v) => v.id);
      for (const v of d.vehicles) vehicles[`${v.id}_${p.from}_${p.to}`] = await api.vehicle(ctx, v.id, q(p));
    }
    roles[key] = { me: strip(await api.me(ctx)), dashboards, vehicles, approvals: ctx.kind === 'OWNER' ? await api.approvals(ctx) : null, fleet: await fleetOps(ctx, ids) };
  }
  const d = await ctxOf('0500000011');
  roles.driver = { me: strip(await api.me(d)), home: await api.driverHome(d), fleet: await fleetOps(d, []) };
  const snap = { generatedAt: today.toISOString(), note: 'بيانات تجريبية مصطنعة — Synthetic demo data', periods, roles };
  writeFileSync(path.resolve(out), JSON.stringify(snap));
  console.log('snapshot written', out, Math.round(JSON.stringify(snap).length / 1024), 'KB');
  await prisma.$disconnect();
})().catch((e) => { console.error(e); process.exit(1); });
