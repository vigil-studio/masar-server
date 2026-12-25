import { orderKey, sourceKey } from '@/lib/order-keys';
import { prisma } from '@/lib/db';
import { dayShare } from '@/lib/money';
import { addDays, dayOf, daysInclusive, dayStart, dayEndExclusive, maxDay, minDay, overlapMs, todayRiyadh } from '@/lib/time';
import { loadSpans, matchDaily, matchSingle, vehiclesOnDay } from './matching';
import { parseRejected, rejectedImpact, type CommittedRow } from './rejected';

export type OrdersStatus = 'OK' | 'NO_ORDERS' | 'NO_REPORT' | 'INCOMPLETE';
type Msg = { ar: string; en: string };
export type VehicleCost = {
  vehicleId: number;
  rent: number; fuel: number; repair: number; other: number;
  expenses: number; settlements: number; net: number;
  byCategory: Record<string, number>;
  pending: { count: number; amount: number };
  returned: { count: number; amount: number };
  /** أرقام المصاريف المعلّقة والمُعادة: المشترك يخص عدة سيارات ويُعدّ مرة واحدة في مجموع الأسطول */
  waiting: { pending: number[]; returned: number[] };
  downtimeMs: number;
  orders: {
    status: OrdersStatus; matched: number; reasons: Msg[]; uncoveredDays: number; ambiguousRows: number; rejectedRows: number;
    /** ملاحظات لا تمنع الحساب، مثل صف مرفوض لا يُعرف مندوبه */
    notes: Msg[];
    /** فترة لم تنتهِ بعد: آخر يوم دخل حساب التكلفة لكل طلب. وnull إذا حُسبت الفترة كاملة */
    through: string | null;
    /** صافي التكلفة المقابل للطلبات المحسوبة (حتى through إن وُجد) */
    net: number;
  };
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
export async function computeCosts(companyId: number, from: string, to: string, vehicleIds?: number[], now = new Date()): Promise<Map<number, VehicleCost>> {
  const vehicles = await prisma.vehicle.findMany({ where: { companyId, ...(vehicleIds ? { id: { in: vehicleIds } } : {}) }, select: { id: true } });
  const map = new Map<number, VehicleCost>();
  for (const v of vehicles) {
    map.set(v.id, {
      vehicleId: v.id, rent: 0, fuel: 0, repair: 0, other: 0, expenses: 0, settlements: 0, net: 0, byCategory: {},
      pending: { count: 0, amount: 0 }, returned: { count: 0, amount: 0 }, waiting: { pending: [], returned: [] }, downtimeMs: 0,
      orders: { status: 'NO_REPORT', matched: 0, reasons: [], uncoveredDays: 0, ambiguousRows: 0, rejectedRows: 0, notes: [], through: null, net: 0 }, perOrder: null,
    });
  }
  const ids = [...map.keys()];
  const cov = await loadCoverage(companyId, from, to, now);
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
        c.orders.net += cov.end === to ? amt : shareInPeriod(p.total, e.serviceStart, e.serviceEnd, from, cov.end);
      } else if (e.status === 'PENDING') {
        c.pending.count++; c.pending.amount += amt; c.waiting.pending.push(e.id);
      } else if (e.status === 'RETURNED') {
        c.returned.count++; c.returned.amount += amt; c.waiting.returned.push(e.id);
      }
    }
  }
  const settlements = await prisma.settlement.findMany({ where: { companyId, vehicleId: { in: ids }, status: 'APPROVED', ...overlapWhere } });
  for (const s of settlements) {
    const c = map.get(s.vehicleId)!;
    c.settlements += shareInPeriod(s.amount, s.serviceStart, s.serviceEnd, from, to);
    c.orders.net -= shareInPeriod(s.amount, s.serviceStart, s.serviceEnd, from, cov.end);
  }
  const pStart = dayStart(from), pEnd = dayEndExclusive(to);
  const downs = await prisma.downtime.findMany({ where: { vehicleId: { in: ids }, startAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gt: pStart } }] } });
  for (const d of downs) map.get(d.vehicleId)!.downtimeMs += overlapMs(d.startAt, d.endAt ?? now, pStart, pEnd < now ? pEnd : now);
  for (const c of map.values()) c.net = c.expenses - c.settlements;

  await computeOrders(companyId, from, cov, map);
  return map;
}

type Coverage = Awaited<ReturnType<typeof loadCoverage>>;
/**
 * الأيام التي تغطيها التقارير المعتمدة. الفترة التي لم تنتهِ (مثل الشهر الجاري) تُحسب حتى آخر يوم مغطى،
 * فلا توصف بالنقص لمجرد أن أيامها القادمة لم تأتِ بعد. أما يوم ناقص في وسطها فنقص حقيقي.
 */
async function loadCoverage(companyId: number, from: string, to: string, now: Date) {
  const imports = await prisma.orderImport.findMany({ where: { companyId, status: 'COMMITTED', periodStart: { lte: to }, periodEnd: { gte: from } }, select: { id: true, sourceName: true, periodStart: true, periodEnd: true, createdAt: true, errorRows: true } });
  // نص الصفوف المرفوضة للدفعات التي فيها مرفوض فقط، وهي قليلة
  const withErrors = imports.filter((i) => i.errorRows > 0).map((i) => i.id);
  const errorsOf = new Map((withErrors.length ? await prisma.orderImport.findMany({ where: { id: { in: withErrors } }, select: { id: true, errors: true } }) : []).map((i) => [i.id, i.errors]));
  const today = todayRiyadh(now), open = to >= today, lastPast = minDay(to, addDays(today, -1));
  const covered = new Set<string>();
  for (const im of imports) {
    // التقرير لا يغطي أيامًا بعد يوم رفعه، حتى لو كُتبت له فترة أطول
    for (let d = maxDay(im.periodStart, from), e = minDay(minDay(im.periodEnd, dayOf(im.createdAt)), to); d <= e; d = addDays(d, 1)) covered.add(d);
  }
  const last = [...covered].sort().at(-1) ?? null;
  const end = open && last ? last : to;
  const uncovered = last ? daysInclusive(from, end) - covered.size : 0;
  return { imports, errorsOf, open, last, end, uncovered, tail: open && last && last < lastPast ? daysInclusive(last, lastPast) - 1 : 0 };
}

/** حالة تقارير الطلبات ومؤشر التكلفة لكل طلب */
async function computeOrders(companyId: number, from: string, cov: Coverage, map: Map<number, VehicleCost>) {
  const to = cov.end;
  const drivers = await prisma.user.findMany({ where: { companyId, driverCode: { not: null } }, select: { id: true, driverCode: true } });
  const byCode = new Map(drivers.map((d) => [d.driverCode!, d.id]));
  const spans = await loadSpans(companyId, undefined, { from, to });
  // لعدد قليل من السيارات تكفي صفوف المناديب الذين استخدموها؛ صف أي مندوب آخر لا يؤثر عليها
  const codes = map.size <= 100 ? drivers.filter((d) => spans.get(d.id)?.some((s) => map.has(s.vehicleId))).map((d) => d.driverCode!) : null;
  const matched = new Map<number, number>();
  const ambiguous = new Map<number, number>();
  // الفترة الطويلة تُقرأ شهرًا شهرًا: الصفوف قد تكون مئات الآلاف، ولا حاجة لإبقائها معًا في الذاكرة
  for (let a = from; a <= to; a = addDays(a, 31)) for (const r of await prisma.orderRow.findMany({ where: { companyId, committed: true, day: { gte: a, lte: minDay(addDays(a, 30), to) }, ...(codes ? { driverCode: { in: codes } } : {}) }, select: { driverCode: true, kind: true, orderAt: true, day: true, count: true } })) {
    const did = byCode.get(r.driverCode);
    const s = did ? spans.get(did) : undefined;
    const m = !did ? { vehicleId: null, reason: 'UNKNOWN_DRIVER' as const } : r.kind === 'SINGLE' && r.orderAt ? matchSingle(s, r.orderAt) : matchDaily(s, r.day);
    if (m.vehicleId != null) matched.set(m.vehicleId, (matched.get(m.vehicleId) ?? 0) + r.count);
    else for (const vid of vehiclesOnDay(s, r.day)) ambiguous.set(vid, (ambiguous.get(vid) ?? 0) + 1);
  }
  // طلبات في يوم لا عهدة موثقة فيه لمندوبها: لا نعرف سيارتها ولا نخمّنها، لكن نذكر عددها لأن تكلفة الطلب لا تشملها
  let orphan = 0;
  for (const g of await prisma.orderRow.groupBy({ by: ['driverCode', 'day'], where: { companyId, committed: true, day: { gte: from, lte: to } }, _sum: { count: true } })) {
    const did = byCode.get(g.driverCode);
    if (!vehiclesOnDay(did ? spans.get(did) : undefined, g.day).length) orphan += g._sum.count ?? 0;
  }
  const parsed = cov.imports.filter((i) => i.errorRows > 0).map((i) => ({ ...i, ...parseRejected(cov.errorsOf.get(i.id) ?? '{}') }));
  const batches = parsed.filter((i) => !i.closed), closed = parsed.filter((i) => i.closed);
  // البدائل: صفوف المندوب في فترة الدفعة، وفي أيام صفوفها المرفوضة خارجها، وأي صف بالمرجع نفسه
  const done = new Map<number, CommittedRow>();
  if (batches.length) {
    const errs = batches.flatMap((x) => x.errors), uniq = (v: (string | null | undefined)[]) => [...new Set(v.filter((x): x is string => !!x))];
    // المصدر نفسه قد يكون مسجلًا قديمًا بكتابات مختلفة، والمقارنة بالمفتاح الموحّد
    const keyed = new Map<string, Set<string>>();
    for (const i of cov.imports) { const k = sourceKey(i.sourceName); keyed.set(k, (keyed.get(k) ?? new Set()).add(i.sourceName)); }
    const spelled = (name: string) => [...(keyed.get(sourceKey(name)) ?? [name])];
    const base = { companyId, committed: true, sourceName: { in: uniq(batches.flatMap((x) => spelled(x.sourceName))) } }, select = { id: true, importId: true, sourceName: true, kind: true, orderRef: true, day: true, driverCode: true, count: true };
    const load = async (where: object) => { for (const r of await prisma.orderRow.findMany({ where: { ...base, ...where }, select })) done.set(r.id, r); };
    for (const x of batches) await load({ sourceName: { in: spelled(x.sourceName) }, day: { gte: x.periodStart, lte: x.periodEnd } });
    for (const [field, list] of [['day', uniq(errs.map((e) => e.day))], ['orderRef', uniq(errs.flatMap((e) => (e.ref ? [e.ref, orderKey(e.ref)] : [])))]] as const) for (let i = 0; i < list.length; i += 500) await load({ [field]: { in: list.slice(i, i + 500) } });
  }
  const rejected = rejectedImpact(batches, [...done.values()], byCode, spans, from, to);
  for (const c of map.values()) {
    const o = c.orders;
    o.matched = matched.get(c.vehicleId) ?? 0;
    o.uncoveredDays = cov.uncovered;
    o.ambiguousRows = ambiguous.get(c.vehicleId) ?? 0;
    o.rejectedRows = rejected.perVehicle.get(c.vehicleId) ?? 0;
    if (!cov.last) {
      o.status = 'NO_REPORT';
      o.reasons.push({ ar: 'لا يوجد تقرير طلبات مستورد لهذه الفترة.', en: 'No order report imported for this period.' });
    } else {
      o.through = cov.open ? cov.last : null;
      if (cov.uncovered > 0) o.reasons.push(cov.open
        ? { ar: `تقارير الطلبات حتى ${cov.last} ينقصها ${cov.uncovered} يوم.`, en: `Order reports up to ${cov.last} are missing ${cov.uncovered} day(s).` }
        : { ar: `تقارير الطلبات لا تغطي ${cov.uncovered} يوم من الفترة.`, en: `Order reports do not cover ${cov.uncovered} day(s) of the period.` });
      if (o.ambiguousRows > 0) o.reasons.push({ ar: `${o.ambiguousRows} صف طلبات لم يُطابق لمندوب استخدم هذه السيارة (مثل استخدام سيارتين في اليوم).`, en: `${o.ambiguousRows} order row(s) could not be matched for a driver who used this vehicle (e.g. two vehicles in a day).` });
      if (o.rejectedRows > 0) o.reasons.push({ ar: `${o.rejectedRows} صف مرفوض يخص مندوبًا استخدم هذه السيارة ولم يُستورد بديله.`, en: `${o.rejectedRows} rejected row(s) belong to a driver who used this vehicle and have not been re-imported.` });
      if (cov.tail > 0) o.notes.push({ ar: `لا يوجد تقرير بعد ${cov.last}: ${cov.tail} يوم مضى لم يدخل الحساب.`, en: `No report after ${cov.last}: ${cov.tail} past day(s) are not included.` });
      if (orphan > 0) o.notes.push({ ar: `${orphan} طلب لمناديب بلا عهدة موثقة في يومها، فلم تُنسب لأي سيارة ولا تدخل تكلفة الطلب.`, en: `${orphan} order(s) belong to drivers with no recorded custody that day, so they are not attributed to any vehicle or counted in cost per order.` });
      if (rejected.unattributed > 0) o.notes.push({ ar: `${rejected.unattributed} صف مرفوض لا يُعرف مندوبه، فلم يُنسب لأي سيارة. راجع الدفعة ${rejected.batchIds.map((i) => `#${i}`).join('، ')}.`, en: `${rejected.unattributed} rejected row(s) have no known driver and were not attributed to any vehicle. See batch ${rejected.batchIds.map((i) => `#${i}`).join(', ')}.` });
      if (closed.length) o.notes.push({ ar: `صفوف مرفوضة أُغلقت يدويًا بعد مراجعتها ولم تُستورد: الدفعة ${closed.map((i) => `#${i.id}`).join('، ')}.`, en: `Rejected rows closed manually after review and not imported: batch ${closed.map((i) => `#${i.id}`).join(', ')}.` });
      o.status = o.reasons.length ? 'INCOMPLETE' : o.matched === 0 ? 'NO_ORDERS' : 'OK';
    }
    c.perOrder = o.status === 'OK' ? Math.round(o.net / o.matched) : null;
  }
}

export function sumCosts(list: VehicleCost[]) {
  const s = { rent: 0, fuel: 0, repair: 0, other: 0, expenses: 0, settlements: 0, net: 0, pending: 0, pendingCount: 0, returned: 0, returnedCount: 0, downtimeMs: 0 };
  const pending = new Set<number>(), returned = new Set<number>();
  for (const c of list) {
    for (const id of c.waiting.pending) pending.add(id);
    for (const id of c.waiting.returned) returned.add(id);
    s.rent += c.rent; s.fuel += c.fuel; s.repair += c.repair; s.other += c.other; s.expenses += c.expenses; s.settlements += c.settlements; s.net += c.net;
    s.pending += c.pending.amount; s.returned += c.returned.amount; s.downtimeMs += c.downtimeMs;
  }
  s.pendingCount = pending.size; s.returnedCount = returned.size;
  return s;
}
