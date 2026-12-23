import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync } from 'node:fs';
import { prisma } from '@/lib/db';
import { computeCosts, sumCosts, type VehicleCost } from '@/server/costs';
import { countAccidents } from '@/server/accidents';
import { documentCounts } from '@/server/documents';
import { byHand, cid, owner } from './kit';

/** مطابقة بيانات العرض: نقرأ الصفوف الخام بـSQL ونعيد الحساب يومًا بيوم بلا أي دالة حساب من المنصة، ثم نقارن بما تعرضه. */
type Row = Record<string, never> & { [k: string]: never };
const q = <T = Row>(sql: string) => prisma.$queryRawUnsafe<T[]>(sql);
const n = (x: unknown) => Number(x);
const day = (ms: number) => new Date(ms + 3 * 3600_000).toISOString().slice(0, 10);
const PERIODS = [['أكتوبر', '2026-10-01', '2026-10-31'], ['نوفمبر', '2026-11-01', '2026-11-30'], ['ديسمبر حتى 22', '2026-12-01', '2026-12-22'], ['منتصف شهرين', '2026-10-17', '2026-11-13'], ['يوم واحد', '2026-11-15', '2026-11-15'], ['الربع', '2026-10-01', '2026-12-31']] as const;
let C = 0, cars: { id: number; code: string }[] = [], spans: { v: number; d: number; s: number; e: number }[] = [];

beforeAll(async () => {
  C = await cid();
  cars = (await q<{ id: number; code: string }>(`SELECT id, code FROM Vehicle WHERE companyId=${C} AND code IN ('12','15','17','19','21','23','25','30')`)).map((x) => ({ id: n(x.id), code: x.code }));
  spans = (await prisma.custody.findMany({ where: { startAt: { not: null }, status: { not: 'CANCELLED' }, vehicle: { companyId: C } } })).map((c) => ({ v: c.vehicleId, d: c.driverId, s: +c.startAt!, e: c.endAt ? +c.endAt : Infinity }));
});

/** الحساب المستقل */
async function mine(from: string, to: string) {
  const out = new Map(cars.map((c) => [c.id, { rent: 0, fuel: 0, repair: 0, other: 0, settlements: 0, pending: 0 }]));
  const parts = await q<{ v: bigint; key: string | null; status: string; total: bigint; s: string; e: string }>(`
    SELECT x.vehicleId v, k.key key, x.status status, x.total total, x.serviceStart s, x.serviceEnd e FROM Expense x JOIN ExpenseCategory k ON k.id=x.categoryId WHERE x.companyId=${C} AND x.vehicleId IS NOT NULL
    UNION ALL SELECT a.vehicleId, k.key, x.status, a.total, x.serviceStart, x.serviceEnd FROM ExpenseAllocation a JOIN Expense x ON x.id=a.expenseId JOIN ExpenseCategory k ON k.id=x.categoryId WHERE x.companyId=${C}`);
  for (const p of parts) { const r = out.get(n(p.v)); if (!r) continue; const h = byHand(n(p.total), p.s, p.e, from, to); if (p.status === 'APPROVED') r[p.key === 'rent' || p.key === 'fuel' || p.key === 'repair' ? p.key : 'other'] += h; else if (p.status === 'PENDING') r.pending += h; }
  for (const s of await q<{ v: bigint; a: bigint; s: string; e: string }>(`SELECT vehicleId v, amount a, serviceStart s, serviceEnd e FROM Settlement WHERE companyId=${C} AND status='APPROVED'`)) { const r = out.get(n(s.v)); if (r) r.settlements += byHand(n(s.a), s.s, s.e, from, to); }
  return out;
}
/** نسبة الطلبات بحساب مستقل: سيارة واحدة فقط كانت مع المندوب */
async function orders(from: string, to: string) {
  const out = new Map<number, number>(cars.map((c) => [c.id, 0]));
  for (const r of await prisma.orderRow.findMany({ where: { companyId: C, committed: true, day: { gte: from, lte: to } } })) {
    const d = await prisma.user.findFirst({ where: { companyId: C, driverCode: r.driverCode } }); if (!d) continue;
    const a = r.kind === 'SINGLE' ? +r.orderAt! : Date.parse(`${r.day}T00:00:00+03:00`), b = r.kind === 'SINGLE' ? a + 1 : a + 86400_000;
    const v = new Set(spans.filter((s) => s.d === d.id && s.s < b && s.e > a).map((s) => s.v));
    if (v.size === 1) { const id = [...v][0]; if (out.has(id)) out.set(id, out.get(id)! + r.count); }
  }
  return out;
}

describe('التكلفة المعروضة = الحساب المستقل بالهللة', () => {
  it.each(PERIODS)('%s', async (_n, from, to) => {
    const got = await computeCosts(C, from, to, cars.map((c) => c.id)), hand = await mine(from, to); expect(cars.length).toBe(8);
    for (const c of cars) { const g = got.get(c.id)!, h = hand.get(c.id)!; expect({ car: c.code, rent: g.rent, fuel: g.fuel, repair: g.repair, other: g.other, settlements: g.settlements, pending: g.pending.amount }).toEqual({ car: c.code, ...h }); expect(g.net).toBe(h.rent + h.fuel + h.repair + h.other - h.settlements); }
  });
  it('مجموع الأشهر الثلاثة = الربع، لكل سيارة', async () => { const ids = cars.map((c) => c.id), run = (a: string, b: string) => computeCosts(C, a, b, ids), m = [await run('2026-10-01', '2026-10-31'), await run('2026-11-01', '2026-11-30'), await run('2026-12-01', '2026-12-31')], z = await run('2026-10-01', '2026-12-31'); for (const id of ids) expect(m.reduce((s, x) => s + x.get(id)!.net, 0)).toBe(z.get(id)!.net); });
  it('إجمالي الأسطول = مجموع السيارات', async () => { const all = [...(await computeCosts(C, '2026-11-01', '2026-11-30')).values()], s = sumCosts(all); expect(s.net).toBe(all.reduce((x: number, c: VehicleCost) => x + c.net, 0)); expect(s.net).toBe(s.rent + s.fuel + s.repair + s.other - s.settlements); });
  it('الطلبات المنسوبة لكل سيارة وتكلفة الطلب في نوفمبر', async () => { const got = await computeCosts(C, '2026-11-01', '2026-11-30', cars.map((c) => c.id)), h = await orders('2026-11-01', '2026-11-30'); for (const c of cars) { const g = got.get(c.id)!; expect([c.code, g.orders.matched]).toEqual([c.code, h.get(c.id)]); if (g.perOrder != null) expect(g.perOrder).toBe(Math.round(g.orders.net / h.get(c.id)!)); } expect([...h.values()].some((x) => x > 0)).toBe(true); });
});

describe('سلامة السجلات', () => {
  const none = async (sql: string) => expect(await q(sql)).toEqual([]);
  it('كل مصروف: الصافي + الضريبة = الإجمالي', () => none(`SELECT id FROM Expense WHERE net+vat<>total OR total<=0`));
  it('كل مصروف مشترك: مجموع الأنصبة = الفاتورة، صافيًا وضريبة', () => none(`SELECT x.id FROM Expense x JOIN ExpenseAllocation a ON a.expenseId=x.id GROUP BY x.id HAVING SUM(a.total)<>x.total OR SUM(a.net)<>x.net OR SUM(a.vat)<>x.vat`));
  it('كل مصروف له سيارة أو توزيع، لا الاثنان ولا بلا أحدهما', () => none(`SELECT x.id FROM Expense x WHERE (x.vehicleId IS NULL) <> EXISTS(SELECT 1 FROM ExpenseAllocation a WHERE a.expenseId=x.id)`));
  it('كل معتمد له من اعتمده ووقته، وكل معلّق بلا قرار', () => none(`SELECT id FROM Expense WHERE (status='APPROVED' AND (decidedById IS NULL OR decidedAt IS NULL)) OR (status='PENDING' AND decidedById IS NOT NULL)`));
  it('لا إيجار مكرر للسيارة في الأيام نفسها', () => none(`SELECT a.id FROM Expense a JOIN Expense b ON a.vehicleId=b.vehicleId AND a.id<b.id AND a.source='CONTRACT' AND b.source='CONTRACT' AND a.status<>'REJECTED' AND b.status<>'REJECTED' AND a.serviceStart<=b.serviceEnd AND b.serviceStart<=a.serviceEnd`));
  it('لا سيارة مع مندوبين ولا مندوب بسيارتين في الوقت نفسه', () => { for (const a of spans) for (const b of spans) if (a !== b && (a.v === b.v || a.d === b.d) && cars.some((c) => c.id === a.v) && cars.some((c) => c.id === b.v)) expect(a.s < b.e && b.s < a.e, `${a.v}/${a.d} مع ${b.v}/${b.d}`).toBe(false); });
  it('العداد لا ينقص مع الزمن لأي سيارة عرض', async () => { for (const c of cars) { const r = await prisma.odometerReading.findMany({ where: { vehicleId: c.id, supersededById: null }, orderBy: [{ at: 'asc' }, { id: 'asc' }] }); for (let i = 1; i < r.length; i++) expect(r[i].value, `سيارة ${c.code} يوم ${day(+r[i].at)}`).toBeGreaterThanOrEqual(r[i - 1].value); } });
  it('كل مرفق له ملف فعلي وسجل يتبعه', async () => { const own = await owner(), T: Record<string, string> = { expense: 'Expense', settlement: 'Settlement', issue: 'Issue', accident: 'Accident', custody: 'Custody', contract: 'Contract', vehicle: 'Vehicle', document: 'VehicleDocument' }; const dir = process.env.STORAGE_DIR || './storage'; for (const a of await prisma.attachment.findMany({ where: { companyId: own.user.companyId } })) { expect((await q(`SELECT id FROM ${T[a.entity]} WHERE id=${a.entityId}`)).length, `${a.entity} ${a.entityId}`).toBe(1); expect(existsSync(`${dir}/${a.storageKey}`), a.fileName).toBe(true); } });
  it('وثيقة سارية واحدة لكل نوع وسيارة، وأعداد الوثائق = (السيارات × 4)', async () => { await none(`SELECT vehicleId FROM VehicleDocument WHERE isCurrent=1 GROUP BY vehicleId, type HAVING COUNT(*)>1`); const c = await documentCounts(C), v = await prisma.vehicle.count({ where: { companyId: C, archived: false } }); expect(Object.values(c).reduce((a, b) => a + b, 0)).toBe(v * 4); });
  it('عدد الحوادث في القائمة = الجدول، وكل حادث أُسند لمندوب كانت السيارة معه', async () => { expect(await countAccidents(await owner(), {})).toBe(n((await q<{ c: bigint }>(`SELECT COUNT(*) c FROM Accident WHERE companyId=${C}`))[0].c)); for (const a of await prisma.accident.findMany({ where: { companyId: C, driverId: { not: null }, vehicleId: { in: cars.map((c) => c.id) } } })) expect(spans.some((s) => s.v === a.vehicleId && s.d === a.driverId && s.s <= +a.occurredAt && +a.occurredAt < s.e), `حادث #${a.number}`).toBe(true); });
  it('لا سجل يشير إلى شيء غير موجود', async () => { expect(await q('PRAGMA foreign_key_check')).toEqual([]); await none(`SELECT id FROM Expense WHERE (estimateId IS NOT NULL AND estimateId NOT IN (SELECT id FROM RepairEstimate)) OR (docAttachmentId IS NOT NULL AND docAttachmentId NOT IN (SELECT id FROM Attachment))`); });
  it('ملف القاعدة سليم', async () => { expect(JSON.stringify(await q('PRAGMA integrity_check'))).toContain('ok'); });
});
