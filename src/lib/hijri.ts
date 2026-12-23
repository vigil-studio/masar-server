import { addDays, isDay } from './time';

/**
 * تحويل التاريخ الهجري إلى ميلادي بتقويم أم القرى المدمج في Node (ICU).
 * لا نخمّن نوع التاريخ: المستخدم يحدده، ونحفظ ما أدخله كما هو، ونعرض الميلادي المستخدم في الحساب.
 */
export type Calendar = 'GREGORIAN' | 'HIJRI';
export const MIN_HIJRI = 1400, MAX_HIJRI = 1500;

const fmt = new Intl.DateTimeFormat('en-u-ca-islamic-umalqura-nu-latn', { timeZone: 'UTC', year: 'numeric', month: 'numeric', day: 'numeric' });

export function toHijri(day: string): { y: number; m: number; d: number } {
  const p = Object.fromEntries(fmt.formatToParts(new Date(day + 'T00:00:00Z')).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day) };
}
const pad = (n: number) => String(n).padStart(2, '0');
export function hijriText(day: string) {
  const h = toHijri(day);
  return `${h.y}-${pad(h.m)}-${pad(h.d)}`;
}
const latin = (s: string) => s.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).trim().replace(/[/.]/g, '-');

function splitDate(input: string) {
  const m = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(latin(input));
  return m ? { y: +m[1], m: +m[2], d: +m[3] } : null;
}

/** YYYY-MM-DD هجري ← ميلادي. يرجع null إذا كان اليوم غير موجود في تقويم أم القرى (مثل 30 في شهر من 29 يومًا). */
export function hijriToDay(input: string): string | null {
  const h = splitDate(input);
  if (!h || h.y < MIN_HIJRI || h.y > MAX_HIJRI || h.m < 1 || h.m > 12 || h.d < 1 || h.d > 30) return null;
  // تقدير قريب ثم تصحيح، والقبول بمطابقة العكس فقط
  const approx = Math.round((h.y - 1400) * 354.367 + (h.m - 1) * 29.53 + (h.d - 1));
  let day = addDays('1979-11-20', approx);
  for (let i = -4; i <= 4; i++) {
    const c = addDays(day, i), x = toHijri(c);
    if (x.y === h.y && x.m === h.m && x.d === h.d) return c;
  }
  return null;
}

export type ParsedDate = { calendar: Calendar; input: string; day: string };
/** يحوّل مدخل المستخدم حسب التقويم الذي اختاره. فارغ = null. خطأ = 'INVALID'. */
export function parseCalendarDate(input: string | null | undefined, calendar: string | null | undefined): ParsedDate | null | 'INVALID' {
  const raw = latin(String(input ?? ''));
  if (!raw) return null;
  const p = splitDate(raw);
  if (!p) return 'INVALID';
  const norm = `${p.y}-${pad(p.m)}-${pad(p.d)}`;
  if (calendar === 'HIJRI') {
    const day = hijriToDay(norm);
    return day ? { calendar: 'HIJRI', input: norm, day } : 'INVALID';
  }
  if (calendar === 'GREGORIAN') return isDay(norm) && p.y >= 1980 && p.y <= 2100 ? { calendar: 'GREGORIAN', input: norm, day: norm } : 'INVALID';
  return 'INVALID';
}
