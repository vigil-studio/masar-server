/**
 * قياس الاستيراد والحساب بأكبر حجم مسموح، على نسخة منسوخة من قاعدة الاختبار الكبيرة:
 * سيارات ومناديب وعهد سابقة (2,000 صف لكل ملف)، ثم تقرير طلبات 20,000 صف فيه صفوف مرفوضة، ثم حساب التكلفة ومطابقتها.
 * التشغيل: npx tsx --conditions=react-server scripts/import-check.ts
 */
import { execSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

(async () => {
  const root = '.tmp/scale', src = readdirSync(root).filter((d) => d.startsWith('cars-300-') && !d.includes('-run-')).sort().at(-1);
  if (!src) throw new Error('npm run scale:seed -- --cars=300');
  const dir = path.resolve('.tmp/import-check', String(Date.now())); mkdirSync(dir, { recursive: true });
  copyFileSync(path.join(root, src, 'scale.db'), path.join(dir, 'x.db'));
  process.env.DATABASE_URL = `file:${path.join(dir, 'x.db').replace(/\\/g, '/')}`; process.env.STORAGE_DIR = path.join(dir, 'storage');
  execSync('npx prisma migrate deploy', { stdio: 'pipe', env: process.env });
  const { prisma } = await import('../src/lib/db'), { ALL_STAFF } = await import('../src/lib/perms');
  const { previewSetup, commitSetup, getSetup } = await import('../src/server/setup-import'), { previewImport, commitImport } = await import('../src/server/orders'), { computeCosts } = await import('../src/server/costs');
  const user = await prisma.user.findFirstOrThrow({ where: { role: { kind: 'OWNER' } } });
  const ctx = { user, kind: 'OWNER' as const, roleName: { ar: '', en: '' }, perms: new Set(ALL_STAFF) }, cid = user.companyId;
  const out: Record<string, unknown>[] = [], N = 2000;
  const time = async <T,>(name: string, fn: () => Promise<T>, note: (r: T) => string) => { const t = performance.now(), r = await fn(); out.push({ name, ms: Math.round(performance.now() - t), note: note(r), rssMB: process.memoryUsage().rss >> 20 }); return r; };
  const up = async (kind: string, rows: string[]) => {
    const id = await time(`معاينة ${kind}`, () => previewSetup(ctx, { kind, fileName: 'x.csv', buf: Buffer.from(rows.join('\n')) }), (x) => `#${x}`), b = (await getSetup(ctx, id)).b;
    await time(`اعتماد ${kind}`, () => commitSetup(ctx, id, true), (n) => `أُضيف ${n} · مرفوض ${b.errorRows}`); return b;
  };
  await up('VEHICLES', ['code,plate,make,model,year,ownership,notes', ...Array.from({ length: N }, (_, i) => `IC${i},ICP ${i},سيدان,صغيرة,2024,owned,`)]);
  await up('DRIVERS', ['driver_code,name,phone', ...Array.from({ length: N }, (_, i) => `ICD-${i},مندوب قياس ${i},05${String(70000000 + i)}`)]);
  // كل سيارة لها عهدة شهر، والصف العاشر من كل عشرة عداده ناقص فيُرفض
  const cu = await up('CUSTODY', ['vehicle_code,driver_code,start,end,start_odometer,end_odometer,notes', ...Array.from({ length: N }, (_, i) => `IC${i},ICD-${i},2026-10-01,2026-10-31,${i % 10 === 9 ? 500 : 100},${i % 10 === 9 ? 100 : 900},`)]);
  const M = 20_000, bad = 200, rows = Array.from({ length: M }, (_, i) => { const d = i % 1800, k = Math.floor(i / 1800) + 1, n = d + Math.floor(d / 9); return `daily,,,2026-10-${String(k).padStart(2, '0')},ICD-${n},${i < bad ? 'x' : 5}`; });
  const id = await time('معاينة الطلبات 20,000', () => previewImport(ctx, { sourceName: 'قياس', periodStart: '2026-10-01', periodEnd: '2026-10-31', fileName: 'o.csv', buf: Buffer.from(['row_type,order_id,order_datetime,date,driver_code,orders_count', ...rows].join('\n')) }), (x) => `#${x}`);
  await time('اعتماد الطلبات 20,000', () => commitImport(ctx, id, true), () => '');
  const batch = await prisma.orderImport.findUniqueOrThrow({ where: { id } }), stored = await prisma.orderRow.aggregate({ where: { importId: id }, _sum: { count: true }, _count: true });
  const costs = await time('حساب تكلفة الأسطول لشهر', () => computeCosts(cid, '2026-10-01', '2026-10-31'), (m) => `${m.size} سيارة`);
  const mine = new Set((await prisma.vehicle.findMany({ where: { code: { startsWith: 'IC' } }, select: { id: true } })).map((v) => v.id)), list = [...costs].filter(([k]) => mine.has(k)).map(([, c]) => c.orders);
  const checks = { custodyRejected: cu.errorRows === N / 10, orderRejected: batch.errorRows === bad, rowsStored: stored._count === M - bad, matchedEqualsStored: list.reduce((s, o) => s + o.matched, 0) === stored._sum.count, affectedVehiclesOnly: list.filter((o) => o.rejectedRows > 0).length === bad };
  console.table(out); console.log(checks);
  mkdirSync('test-results', { recursive: true }); writeFileSync('test-results/import-check.json', JSON.stringify({ at: new Date().toISOString(), commit: execSync('git rev-parse HEAD').toString().trim(), steps: out, checks }, null, 2));
  await prisma.$disconnect(); process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
})().catch((e) => { console.error(e); process.exit(1); });
