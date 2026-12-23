import { describe, it, expect } from 'vitest';
import { computeVat, dayShare, fmtSar, parseSar, splitByWeights, type VatMode } from '@/lib/money';
import { addDays, dayOf, daysInclusive, isDay, monthRange, parsePeriod, riyadhLocalToDate } from '@/lib/time';
import { hijriToDay, hijriText, parseCalendarDate } from '@/lib/hijri';

describe('الضريبة: أرقام محسوبة يدويًا', () => {
  it.each<[string, number, VatMode, number, number, number, number]>([
    ['115 شامل = 100 + 15', 11500, 'INCLUSIVE', 1500, 10000, 1500, 11500],
    ['1 ريال شامل = 0.87 + 0.13', 100, 'INCLUSIVE', 1500, 87, 13, 100],
    ['هللة واحدة شاملة', 1, 'INCLUSIVE', 1500, 1, 0, 1],
    ['999.99 شامل', 99999, 'INCLUSIVE', 1500, 86956, 13043, 99999],
    ['105 شامل بنسبة 5٪', 10500, 'INCLUSIVE', 500, 10000, 500, 10500],
    ['100 غير شامل = 115', 10000, 'EXCLUSIVE', 1500, 10000, 1500, 11500],
    ['3.33 غير شامل: 0.4995 تُقرّب 0.50', 333, 'EXCLUSIVE', 1500, 333, 50, 383],
    ['3 هللات غير شاملة: الضريبة صفر', 3, 'EXCLUSIVE', 1500, 3, 0, 3],
    ['نصف هللة تُقرّب لأعلى', 10, 'EXCLUSIVE', 1500, 10, 2, 12],
    ['غير خاضع', 11500, 'EXEMPT', 1500, 11500, 0, 11500],
    ['نسبة صفر', 11500, 'INCLUSIVE', 0, 11500, 0, 11500],
  ])('%s', (_n, amount, mode, rate, net, vat, total) => { expect(computeVat(amount, mode, rate)).toEqual({ net, vat, total }); });
  it('الصافي + الضريبة = الإجمالي دائمًا، من هللة إلى 20,000 هللة', () => {
    for (let a = 1; a <= 20000; a++) for (const m of ['INCLUSIVE', 'EXCLUSIVE'] as const) { const r = computeVat(a, m, 1500); if (r.net + r.vat !== r.total) throw new Error(`${a} ${m}`); }
  });
});

describe('قراءة المبلغ المكتوب', () => {
  it.each<[string, number | null]>([
    ['1200', 120000], ['1,200.50', 120050], ['١٢٠٠', 120000], ['١٬٢٠٠٫٥', 120050], ['0.01', 1], [' 5 ', 500],
    ['', null], ['-5', null], ['1.234', null], ['abc', null], ['1e5', null], ['5.', null],
  ])('«%s»', (s, v) => { expect(parseSar(s)).toBe(v); });
  it('العرض بعد القراءة يعطي المبلغ نفسه', () => { for (const h of [1, 99, 100, 120050, 99999999]) expect(parseSar(fmtSar(h, 'ar', false))).toBe(h); });
});

describe('التوزيع بلا فقد هللة', () => {
  it('100 ريال على 3 أيام', () => { expect([0, 1, 2].map((k) => dayShare(10000, 3, k, k + 1))).toEqual([3334, 3333, 3333]); });
  it('هللة واحدة على 31 يومًا تبقى هللة', () => { expect(dayShare(1, 31, 0, 31)).toBe(1); expect(dayShare(1, 31, 1, 31)).toBe(0); });
  it('أي تقسيم للفترة مجموعه المبلغ', () => { for (const [t, d] of [[99999, 31], [7, 30], [123457, 365]]) for (let k = 0; k <= d; k++) expect(dayShare(t, d, 0, k) + dayShare(t, d, k, d)).toBe(t); });
  it('توزيع على سيارات بأوزان مختلفة يساوي الإجمالي', () => { for (const w of [[1, 1, 1], [5, 3, 2], [1, 999]]) expect(splitByWeights(10001, w).reduce((a, b) => a + b, 0)).toBe(10001); });
});

describe('التاريخ بتوقيت الرياض', () => {
  it('11:59 مساءً في الرياض يبقى اليوم نفسه', () => { expect(dayOf(new Date('2026-12-31T20:59:00Z'))).toBe('2026-12-31'); });
  it('منتصف الليل في الرياض يوم جديد', () => { expect(dayOf(new Date('2026-12-31T21:00:00Z'))).toBe('2027-01-01'); });
  it('فبراير 28 يومًا، وفي الكبيسة 29', () => { expect(monthRange('2026-02-10').to).toBe('2026-02-28'); expect(monthRange('2028-02-10').to).toBe('2028-02-29'); });
  it('عدد الأيام يشمل الطرفين ويعبر السنة', () => { expect(daysInclusive('2026-12-31', '2027-01-01')).toBe(2); expect(daysInclusive('2026-05-05', '2026-05-05')).toBe(1); });
  it.each(['2026-02-29', '2026-13-01', '2026-1-1', '2026-04-31', '', 'اليوم'])('يوم غير صحيح: «%s»', (d) => { expect(isDay(d)).toBe(false); });
  it('وقت 24:00 أو 10:60 مرفوض', () => { expect(riyadhLocalToDate('2026-12-01 24:00')).toBeNull(); expect(riyadhLocalToDate('2026-12-01 10:60')).toBeNull(); });
  it('فترة معكوسة تُصحّح، والطويلة جدًا تُحدّ بسنتين', () => {
    expect(parsePeriod({ from: '2026-12-31', to: '2026-12-01' })).toEqual({ from: '2026-12-01', to: '2026-12-31' });
    const p = parsePeriod({ from: '2000-01-01', to: '2026-12-01' }); expect(daysInclusive(p.from, p.to)).toBe(731);
  });
});

describe('التاريخ الهجري (بدايات أشهر معلنة في أم القرى)', () => {
  it.each([['1445-01-01', '2023-07-19'], ['1446-09-01', '2025-03-01'], ['1447-01-01', '2025-06-26'], ['1448-01-01', '2026-06-16']])('%s هـ = %s', (h, g) => { expect(hijriToDay(h)).toBe(g); expect(hijriText(g)).toBe(h); });
  it('ألف يوم متتالٍ ذهابًا وإيابًا بلا فرق', () => { for (let i = 0; i < 1000; i++) { const d = addDays('2025-01-01', i); expect(hijriToDay(hijriText(d))).toBe(d); } });
  it('شهر 13 أو سنة هجرية في خانة الميلادي: مرفوض', () => { expect(parseCalendarDate('1448-13-01', 'HIJRI')).toBe('INVALID'); expect(parseCalendarDate('1448-05-01', 'GREGORIAN')).toBe('INVALID'); });
  it('تاريخ بلا تحديد التقويم: لا نخمّن', () => { expect(parseCalendarDate('2026-05-01', '')).toBe('INVALID'); });
});
