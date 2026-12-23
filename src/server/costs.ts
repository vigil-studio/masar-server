import { prisma } from '@/lib/db';
import { dayShare } from '@/lib/money';
import { addDays, daysInclusive, dayStart, dayEndExclusive, maxDay, minDay, overlapMs } from '@/lib/time';
import { loadSpans, matchDaily, matchSingle, vehiclesOnDay } from './matching';

export type OrdersStatus = 'OK' | 'NO_ORDERS' | 'NO_REPORT' | 'INCOMPLETE';
export type VehicleCost = {
  vehicleId: number;
  rent: number; fuel: number; repair: number; other: number;
  expenses: number; settlements: number; net: number;
  byCategory: Record<string, number>;
  pending: { count: number; amount: number };
  returned: { count: number; amount: number };
  downtimeMs: number;
  orders: { status: OrdersStatus; matched: number; reasons: { ar: string; en: string }[]; uncoveredDays: number; ambiguousRows: number };
  perOrder: number | null; // هللة لكل طلب
};

/** نصيب مصروف (أو جزء منه) داخل الفترة حسب أيام الخدمة */
function shareInPeriod(total: number, sStart: string, sEnd: string, from: string, to: string) {
  const n = daysInclusive(sStart, sEnd);
  const f = maxDay(sStart, from), t = minDay(sEnd, to);
  if (f > t) return 0;
  const k0 = daysInclusive(sStart, f) - 1;
  const k1 = daysInclusive(sStart, t);
  return dayShare(total, n, k0, k1);
}

/**
 * يحسب تكلفة السيارات في فترة. المعتمد فقط يدخل الحساب.
 * المصاريف تُنسب لفترة الخدمة وتوزّع على أيامها؛ التسويات المعتمدة تُخصم.
 */
export async function computeCosts(companyId: number, from: string, to: string, vehicleIds?: number[]): Promise<Map<number, VehicleCost>> {
  const vehicles = await prisma.vehicle.findMany({ where: { companyId, ...(vehicleIds ? { id: { in: vehicleIds } } : {}) }, select: { id: true } });
  const map = new Map<number, VehicleCost>();
  for (const v of vehicles) {
    map.set(v.id, {
      vehicleId: v.id, rent: 0, fuel: 0, repair: 0, other: 0, expenses: 0, settlements: 0, net: 0, byCategory: {},
      pending: { count: 0, amount: 0 }, returned: { count: 0, amount: 0 }, downtimeMs: 0,
      orders: { status: 'NO_REPORT', matched: 0, reasons: [], uncoveredDays: 0, ambiguousRows: 0 }, perOrder: null,
    });
  }
  const ids = [...map.keys()];
  const overlapWhere = { serviceStart: { lte: to }, serviceEnd: { gte: from } };
  // الأعمدة المطلوبة فقط: الأسطول الكبير فيه آلاف المصاريف في الشهر. المشترك وحده يحتاج توزيعه.
  const cols = { id: true, vehicleId: true, total: true, serviceStart: true, serviceEnd: true, status: true, categoryId: true } as const;
  const [direct, shared, cats] = await Promise.all([
    prisma.expense.findMany({ where: { companyId, ...overlapWhere, vehicleId: { in: ids } }, select: cols }),
    prisma.expense.findMany({ where: { companyId, ...overlapWhere, vehicleId: null, allocations: { some: { vehicleId: { in: ids } } } }, select: { ...cols, allocations: { select: { vehicleId: true, total: true } } } }),
    prisma.expenseCategory.findMany({ where: { companyId }, select: { id: true, key: true } }),
  ]);
  const keyOf = new Map(cats.map((c) => [c.id, c.key]));
  const expenses = [...direct.map((e) => ({ ...e, allocations: [] as { vehicleId: number; total: number }[] })), ...shared].sort((a, b) => a.id - b.id);
  for (const e of expenses) {
    const parts = e.vehicleId != null ? [{ vehicleId: e.vehicleId, total: e.total }] : e.allocations.map((a) => ({ vehicleId: a.vehicleId, total: a.total }));
    for (const p of parts) {
      const c = map.get(p.vehicleId);
      if (!c) continue;
      const amt = shareInPeriod(p.total, e.serviceStart, e.serviceEnd, from, to);
      if (e.status === 'APPROVED') {
        const key = keyOf.get(e.categoryId) ?? `cat:${e.categoryId}`;
        c.byCategory[key] = (c.byCategory[key] ?? 0) + amt;
        if (key === 'rent') c.rent += amt; else if (key === 'fuel') c.fuel += amt; else if (key === 'repair') c.repair += amt; else c.other += amt;
        c.expenses += amt;
      } else if (e.status === 'PENDING') {
        c.pending.count++; c.pending.amount += amt;
      } else if (e.status === 'RETURNED') {
        c.returned.count++; c.returned.amount += amt;
      }
    }
  }
  const settlements = await prisma.settlement.findMany({ where: { companyId, vehicleId: { in: ids }, status: 'APPROVED', ...overlapWhere } });
  for (const s of settlements) {
    const c = map.get(s.vehicleId)!;
    c.settlements += shareInPeriod(s.amount, s.serviceStart, s.serviceEnd, from, to);
  }
  const pStart = dayStart(from), pEnd = dayEndExclusive(to);
  const downs = await prisma.downtime.findMany({ where: { vehicleId: { in: ids }, startAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gt: pStart } }] } });
  const now = new Date();
  for (const d of downs) map.get(d.vehicleId)!.downtimeMs += overlapMs(d.startAt, d.endAt ?? now, pStart, pEnd < now ? pEnd : now);
  for (const c of map.values()) c.net = c.expenses - c.settlements;

  await computeOrders(companyId, from, to, map);
  return map;
}

/** حالة تقارير الطلبات ومؤشر التكلفة لكل طلب */
async function computeOrders(companyId: number, from: string, to: string, map: Map<number, VehicleCost>) {
  const imports = await prisma.orderImport.findMany({ where: { companyId, status: 'COMMITTED', periodStart: { lte: to }, periodEnd: { gte: from } } });
  // الأيام المغطاة بتقارير مستوردة
  const covered = new Set<string>();
  let rejectedInPeriod = 0;
  for (const im of imports) {
    for (let d = maxDay(im.periodStart, from); d <= minDay(im.periodEnd, to); d = addDays(d, 1)) covered.add(d);
    rejectedInPeriod += im.errorRows;
  }
  const totalDays = daysInclusive(from, to);
  const uncovered = totalDays - covered.size;
  const drivers = await prisma.user.findMany({ where: { companyId, driverCode: { not: null } }, select: { id: true, driverCode: true } });
  const byCode = new Map(drivers.map((d) => [d.driverCode!, d.id]));
  const spans = await loadSpans(companyId);
  // لعدد قليل من السيارات تكفي صفوف المناديب الذين استخدموها؛ صف أي مندوب آخر لا يؤثر عليها
  const codes = map.size <= 100 ? drivers.filter((d) => spans.get(d.id)?.some((s) => map.has(s.vehicleId))).map((d) => d.driverCode!) : null;
  const rows = await prisma.orderRow.findMany({ where: { companyId, committed: true, day: { gte: from, lte: to }, ...(codes ? { driverCode: { in: codes } } : {}) }, select: { driverCode: true, kind: true, orderAt: true, day: true, count: true } });
  const matched = new Map<number, number>();
  const ambiguous = new Map<number, number>();
  for (const r of rows) {
    const did = byCode.get(r.driverCode);
    const s = did ? spans.get(did) : undefined;
    const m = !did ? { vehicleId: null, reason: 'UNKNOWN_DRIVER' as const } : r.kind === 'SINGLE' && r.orderAt ? matchSingle(s, r.orderAt) : matchDaily(s, r.day);
    if (m.vehicleId != null) matched.set(m.vehicleId, (matched.get(m.vehicleId) ?? 0) + r.count);
    else for (const vid of vehiclesOnDay(s, r.day)) ambiguous.set(vid, (ambiguous.get(vid) ?? 0) + 1);
  }
  for (const c of map.values()) {
    const o = c.orders;
    o.matched = matched.get(c.vehicleId) ?? 0;
    o.uncoveredDays = uncovered;
    o.ambiguousRows = ambiguous.get(c.vehicleId) ?? 0;
    if (covered.size === 0) {
      o.status = 'NO_REPORT';
      o.reasons.push({ ar: 'لا يوجد تقرير طلبات مستورد لهذه الفترة.', en: 'No order report imported for this period.' });
    } else {
      if (uncovered > 0) o.reasons.push({ ar: `تقارير الطلبات لا تغطي ${uncovered} يوم من الفترة.`, en: `Order reports do not cover ${uncovered} day(s) of the period.` });
      if (o.ambiguousRows > 0) o.reasons.push({ ar: `${o.ambiguousRows} صف طلبات لم يُطابق لمندوب استخدم هذه السيارة (مثل استخدام سيارتين في اليوم).`, en: `${o.ambiguousRows} order row(s) could not be matched for a driver who used this vehicle (e.g. two vehicles in a day).` });
      if (rejectedInPeriod > 0) o.reasons.push({ ar: `${rejectedInPeriod} صف مرفوض في تقارير الفترة لم يُستورد.`, en: `${rejectedInPeriod} rejected row(s) in this period's reports were not imported.` });
      o.status = o.reasons.length ? 'INCOMPLETE' : o.matched === 0 ? 'NO_ORDERS' : 'OK';
    }
    c.perOrder = o.status === 'OK' ? Math.round(c.net / o.matched) : null;
  }
}

export function sumCosts(list: VehicleCost[]) {
  const s = { rent: 0, fuel: 0, repair: 0, other: 0, expenses: 0, settlements: 0, net: 0, pending: 0, pendingCount: 0, returned: 0, returnedCount: 0, downtimeMs: 0 };
  for (const c of list) {
    s.rent += c.rent; s.fuel += c.fuel; s.repair += c.repair; s.other += c.other; s.expenses += c.expenses; s.settlements += c.settlements; s.net += c.net;
    s.pending += c.pending.amount; s.pendingCount += c.pending.count; s.returned += c.returned.amount; s.returnedCount += c.returned.count; s.downtimeMs += c.downtimeMs;
  }
  return s;
}
