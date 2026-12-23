import { vehiclesOnDay, type CustodySpan } from './matching';

/** صف مرفوض من تقرير طلبات. الحقول الاختيارية غائبة في الدفعات القديمة التي حُفظ فيها الصف والسبب فقط. */
export type RejectedRow = { row: number; ar: string; en: string; code?: string | null; day?: string | null; kind?: 'SINGLE' | 'DAILY' | null; ref?: string | null; count?: number | null };
export type RejectBatch = { id: number; sourceName: string; periodStart: string; periodEnd: string; errors: RejectedRow[] };
export type CommittedRow = { importId: number; sourceName: string; kind: string; orderRef: string | null; day: string; driverCode: string; count: number };

export function parseRejected(json: string): RejectedRow[] {
  try { const e = (JSON.parse(json) as { errors?: RejectedRow[] }).errors; return Array.isArray(e) ? e : []; } catch { return []; }
}

/**
 * أثر الصفوف المرفوضة على كل سيارة.
 * - الصف يخص السيارات التي استخدمها مندوبه في يومه فقط. إن لم يُعرف اليوم فالسيارات التي استخدمها خلال فترة التقرير.
 * - يسقط أثر الصف إذا وصل الطلب نفسه أو إجمالي اليوم نفسه في دفعة معتمدة من المصدر نفسه.
 * - ما لا يُعرف مندوبه لا يُحمَّل على أي سيارة، ويُرجع عدده ليظهر ملاحظةً.
 */
export function rejectedImpact(batches: RejectBatch[], committed: CommittedRow[], idOf: Map<string, number>, spans: Map<number, CustodySpan[]>, from: string, to: string) {
  const refs = new Set<string>(), refsAny = new Set<string>(), total = new Map<string, number>(), later = new Map<string, number>();
  const max = (k: string, id: number) => { if ((later.get(k) ?? 0) < id) later.set(k, id); };
  for (const r of committed) {
    if (r.orderRef) { refs.add(`${r.sourceName}|${r.driverCode}|${r.orderRef}`); refsAny.add(`${r.sourceName}|${r.orderRef}`); }
    const d = `${r.sourceName}|${r.driverCode}|${r.day}`;
    total.set(d, (total.get(d) ?? 0) + r.count);
    max(d, r.importId); max(`${r.sourceName}|${r.driverCode}`, r.importId);
  }
  const perVehicle = new Map<number, number>(), batchIds = new Set<number>();
  let unattributed = 0;
  for (const b of batches) for (const e of b.errors) {
    if (e.day && (e.day < from || e.day > to)) continue;
    const code = e.code || null, did = code ? idOf.get(code) : undefined;
    if (did === undefined) {
      if (e.ref && refsAny.has(`${b.sourceName}|${e.ref}`)) continue;
      unattributed++; batchIds.add(b.id);
      continue;
    }
    const key = `${b.sourceName}|${code}`;
    const solved = e.ref ? refs.has(`${key}|${e.ref}`)
      : e.day ? (e.count != null && total.get(`${key}|${e.day}`) === e.count) || (later.get(`${key}|${e.day}`) ?? 0) > b.id
        : (later.get(key) ?? 0) > b.id;
    if (solved) continue;
    const s = spans.get(did), a = e.day ?? (b.periodStart > from ? b.periodStart : from), z = e.day ?? (b.periodEnd < to ? b.periodEnd : to);
    for (const vid of vehiclesOnDay(s, a, z)) perVehicle.set(vid, (perVehicle.get(vid) ?? 0) + 1);
  }
  return { perVehicle, unattributed, batchIds: [...batchIds] };
}
