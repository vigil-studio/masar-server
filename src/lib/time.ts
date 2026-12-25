// المنطقة الزمنية التشغيلية: Asia/Riyadh (UTC+3 ثابت، بلا توقيت صيفي).
// نخزن الأوقات UTC، والأيام كنص YYYY-MM-DD بتوقيت الرياض.
export const TZ = 'Asia/Riyadh';
const OFFSET_MS = 3 * 3600_000;
const DAY = 86400_000;

export function dayOf(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 10);
}
export function todayRiyadh(now = new Date()): string {
  return dayOf(now);
}
/** بداية اليوم بتوقيت الرياض كلحظة UTC */
export function dayStart(day: string): Date {
  assertDay(day);
  return new Date(Date.parse(day + 'T00:00:00Z') - OFFSET_MS);
}
/** نهاية الفترة (حصرية): بداية اليوم التالي */
export function dayEndExclusive(day: string): Date {
  return new Date(dayStart(day).getTime() + DAY);
}
export function addDays(day: string, n: number): string {
  return new Date(Date.parse(day + 'T00:00:00Z') + n * DAY).toISOString().slice(0, 10);
}
/** عدد الأيام شاملًا الطرفين */
export function daysInclusive(from: string, to: string): number {
  return Math.round((Date.parse(to + 'T00:00:00Z') - Date.parse(from + 'T00:00:00Z')) / DAY) + 1;
}
export function isDay(s: unknown): s is string {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}
export function assertDay(s: string) {
  if (!isDay(s)) throw new Error('Invalid day: ' + s);
}
export function monthRange(day: string): { from: string; to: string } {
  const [y, m] = day.split('-').map(Number);
  const from = `${y}-${String(m).padStart(2, '0')}-01`;
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from, to: `${y}-${String(m).padStart(2, '0')}-${String(last).padStart(2, '0')}` };
}
export function maxDay(a: string, b: string) { return a > b ? a : b; }
export function minDay(a: string, b: string) { return a < b ? a : b; }
/** تقاطع مجالين يوميين (شامل) — يرجع عدد الأيام */
export function overlapDays(aFrom: string, aTo: string, bFrom: string, bTo: string): number {
  const f = maxDay(aFrom, bFrom), t = minDay(aTo, bTo);
  return f > t ? 0 : daysInclusive(f, t);
}
/** تقاطع فترتين زمنيتين بالمللي ثانية */
export function overlapMs(aStart: Date, aEnd: Date, bStart: Date, bEnd: Date): number {
  const s = Math.max(aStart.getTime(), bStart.getTime());
  const e = Math.min(aEnd.getTime(), bEnd.getTime());
  return Math.max(0, e - s);
}
/** يقرأ الفترة من معاملات الرابط، والافتراضي الشهر الحالي */
export function parsePeriod(sp: { from?: string | string[]; to?: string | string[] } | undefined, now = new Date()) {
  const def = monthRange(todayRiyadh(now));
  let from = typeof sp?.from === 'string' && isDay(sp.from) ? sp.from : def.from;
  let to = typeof sp?.to === 'string' && isDay(sp.to) ? sp.to : def.to;
  if (from > to) [from, to] = [to, from];
  if (daysInclusive(from, to) > 731) to = addDays(from, 730);
  return { from, to };
}
/** يحوّل "YYYY-MM-DDTHH:mm" (توقيت الرياض) إلى Date */
export function riyadhLocalToDate(s: string): Date | null {
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(s.trim());
  if (!m || !isDay(m[1])) return null;
  const h = +m[2], mi = +m[3], se = m[4] ? +m[4] : 0;
  if (h > 23 || mi > 59 || se > 59) return null;
  return new Date(dayStart(m[1]).getTime() + ((h * 60 + mi) * 60 + se) * 1000);
}
export function toRiyadhLocalInput(d: Date): string {
  return new Date(d.getTime() + OFFSET_MS).toISOString().slice(0, 16);
}

/** أطول فترة خدمة لسجل واحد: ثلاث سنوات. فترة أطول منها خطأ كتابة في السنة غالبًا، وتوزّع المبلغ على أيام لا تخصه. */
export const MAX_SERVICE_DAYS = 1096;
/** فترة خدمة معقولة: يومان صحيحان مرتبان، بين 2000 و2100، وبطول لا يتجاوز MAX_SERVICE_DAYS */
export const isServicePeriod = (start: string, end: string) => isDay(start) && isDay(end) && start <= end && start >= '2000-01-01' && end <= '2100-12-31' && daysInclusive(start, end) <= MAX_SERVICE_DAYS;
