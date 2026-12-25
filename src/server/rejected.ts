import { orderKey, sourceKey } from '@/lib/order-keys';
import { maxDay, minDay } from '@/lib/time';
import { vehiclesOnDay, type CustodySpan } from './matching';

/** صف مرفوض من تقرير طلبات. الحقول الاختيارية غائبة في الدفعات القديمة التي حُفظ فيها الصف والسبب فقط. */
export type RejectedRow = { row: number; ar: string; en: string; code?: string | null; day?: string | null; kind?: 'SINGLE' | 'DAILY' | null; ref?: string | null; count?: number | null };
export type RejectBatch = { id: number; sourceName: string; periodStart: string; periodEnd: string; errors: RejectedRow[] };
export type CommittedRow = { importId: number; sourceName: string; kind: string; orderRef: string | null; day: string; driverCode: string; count: number };

export type ClosedInfo = { reason: string; by: string; at: string };
export function parseRejected(json: string): { errors: RejectedRow[]; closed: ClosedInfo | null } {
  try { const e = JSON.parse(json) as { errors?: RejectedRow[]; closed?: ClosedInfo }; return { errors: Array.isArray(e.errors) ? e.errors : [], closed: e.closed ?? null }; } catch { return { errors: [], closed: null }; }
}

/**
 * أثر الصفوف المرفوضة على كل سيارة.
 * - الصف يخص السيارات التي استخدمها مندوبه في يومه فقط. إن لم يُعرف اليوم فالسيارات التي استخدمها خلال فترة التقرير.
 * - يسقط أثر الصف إذا وصل الطلب نفسه أو إجمالي اليوم نفسه في دفعة معتمدة من المصدر نفسه.
 * - صف من دفعة قديمة لم يُحفظ مندوبه: قد يخص أي سيارة، فيبقى نقصًا على سيارات فترة الدفعة حتى تُراجع وتُغلق صفوفها.
 * - ما لا يُعرف مندوبه لا يُحمَّل على أي سيارة، ويُرجع عدده ليظهر ملاحظةً.
 */
export function rejectedImpact(batches: RejectBatch[], committed: CommittedRow[], idOf: Map<string, number>, spans: Map<number, CustodySpan[]>, from: string, to: string) {
  const refs = new Set<string>(), refsAny = new Set<string>(), total = new Map<string, number>(), rowsOf = new Map<string, { id: number; day: string }[]>();
  const keys = new Map<string, string>(), key = (name: string) => keys.get(name) ?? keys.set(name, sourceKey(name)).get(name)!;
  // دفعة لاحقة فيها صفوف للمندوب نفسه داخل المدة المقصودة نفسها
  const later = (k: string, id: number, a: string, z: string) => !!rowsOf.get(k)?.some((r) => r.id > id && r.day >= a && r.day <= z);
  for (const r of committed) {
    // المقارنة بالمفتاح الموحّد كما في الاستيراد: «ord-1» و«ORD-1» طلب واحد
    const src = key(r.sourceName);
    if (r.orderRef) { const ref = orderKey(r.orderRef); refs.add(`${src}|${r.driverCode}|${ref}`); refsAny.add(`${src}|${ref}`); }
    const d = `${src}|${r.driverCode}|${r.day}`;
    total.set(d, (total.get(d) ?? 0) + r.count);
    const k = `${src}|${r.driverCode}`;
    (rowsOf.get(k) ?? rowsOf.set(k, []).get(k)!).push({ id: r.importId, day: r.day });
  }
  const perVehicle = new Map<number, number>(), batchIds = new Set<number>();
  let unattributed = 0;
  for (const b of batches) for (const e of b.errors) {
    if (e.day && (e.day < from || e.day > to)) continue;
    if (e.code === undefined) {
      const seen = new Set<number>();
      for (const s of spans.values()) for (const vid of vehiclesOnDay(s, maxDay(b.periodStart, from), minDay(b.periodEnd, to))) seen.add(vid);
      for (const vid of seen) perVehicle.set(vid, (perVehicle.get(vid) ?? 0) + 1);
      continue;
    }
    const code = e.code || null, did = code ? idOf.get(code) : undefined;
    if (did === undefined) {
      if (e.ref && refsAny.has(`${key(b.sourceName)}|${orderKey(e.ref)}`)) continue;
      unattributed++; batchIds.add(b.id);
      continue;
    }
    const who = `${key(b.sourceName)}|${code}`;
    const solved = e.ref ? refs.has(`${who}|${orderKey(e.ref)}`)
      : e.day ? (e.count != null && total.get(`${who}|${e.day}`) === e.count) || later(who, b.id, e.day, e.day)
        : later(who, b.id, b.periodStart, b.periodEnd);
    if (solved) continue;
    const s = spans.get(did), a = e.day ?? maxDay(b.periodStart, from), z = e.day ?? minDay(b.periodEnd, to);
    for (const vid of vehiclesOnDay(s, a, z)) perVehicle.set(vid, (perVehicle.get(vid) ?? 0) + 1);
  }
  return { perVehicle, unattributed, batchIds: [...batchIds] };
}
