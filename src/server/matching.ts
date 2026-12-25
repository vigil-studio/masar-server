import { prisma } from '@/lib/db';
import { dayStart, dayEndExclusive } from '@/lib/time';

/**
 * مطابقة الطلبات مع السيارات: تعتمد على رقم المندوب الثابت وسجل العهدة الفعلي فقط.
 * لا مطابقة بالأسماء، ولا توزيع تقديري، ولا ذكاء اصطناعي.
 */
export type CustodySpan = { vehicleId: number; driverId: number; start: Date; end: Date };
export type MatchResult = { vehicleId: number | null; reason: null | 'NO_CUSTODY' | 'MULTI_VEHICLE' | 'UNKNOWN_DRIVER' };

/** range: عهد تتقاطع مع هذه الأيام فقط. بلا مدة يُقرأ سجل العهد كله، ويكبر مع السنوات. العهدة المفتوحة (بلا نهاية) تدخل دائمًا. */
export async function loadSpans(companyId: number, driverIds?: number[], range?: { from: string; to: string }) {
  const cs = await prisma.custody.findMany({
    where: { vehicle: { companyId }, startAt: range ? { lt: dayEndExclusive(range.to) } : { not: null }, ...(range ? { OR: [{ endAt: null }, { endAt: { gt: dayStart(range.from) } }] } : {}), status: { in: ['ACTIVE', 'RETURN_REQUESTED', 'CLOSED'] }, ...(driverIds ? { driverId: { in: driverIds } } : {}) },
    select: { vehicleId: true, driverId: true, startAt: true, endAt: true },
  });
  const far = new Date('2999-01-01T00:00:00Z');
  const byDriver = new Map<number, CustodySpan[]>();
  for (const c of cs) {
    const s = { vehicleId: c.vehicleId, driverId: c.driverId, start: c.startAt!, end: c.endAt ?? far };
    (byDriver.get(c.driverId) ?? byDriver.set(c.driverId, []).get(c.driverId)!).push(s);
  }
  return byDriver;
}

export function matchSingle(spans: CustodySpan[] | undefined, at: Date): MatchResult {
  const hits = (spans ?? []).filter((s) => s.start <= at && at < s.end);
  const vs = new Set(hits.map((h) => h.vehicleId));
  if (vs.size === 1) return { vehicleId: hits[0].vehicleId, reason: null };
  return { vehicleId: null, reason: vs.size === 0 ? 'NO_CUSTODY' : 'MULTI_VEHICLE' };
}

/** الإجمالي اليومي: يُنسب فقط إذا استخدم المندوب سيارة واحدة طوال ما وُثّق له في ذلك اليوم */
export function matchDaily(spans: CustodySpan[] | undefined, day: string): MatchResult {
  const a = dayStart(day), b = dayEndExclusive(day);
  const hits = (spans ?? []).filter((s) => s.start < b && s.end > a);
  const vs = new Set(hits.map((h) => h.vehicleId));
  if (vs.size === 1) return { vehicleId: hits[0].vehicleId, reason: null };
  return { vehicleId: null, reason: vs.size === 0 ? 'NO_CUSTODY' : 'MULTI_VEHICLE' };
}

/** السيارات التي استخدمها مندوب في يوم (لتحديد الصفوف غير المطابقة التي قد تخص سيارة) */
export function vehiclesOnDay(spans: CustodySpan[] | undefined, day: string, lastDay = day): number[] {
  const a = dayStart(day), b = dayEndExclusive(lastDay);
  return [...new Set((spans ?? []).filter((s) => s.start < b && s.end > a).map((s) => s.vehicleId))];
}
