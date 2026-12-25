import { DomainError } from './errors';
// كل المبالغ بالهللة (عدد صحيح). لا عمليات عشرية على المال.
export type VatMode = 'INCLUSIVE' | 'EXCLUSIVE' | 'EXEMPT';

/** يحسب الصافي والضريبة والإجمالي. rateBp بنقاط الأساس (1500 = 15٪). */
export function computeVat(amount: number, mode: VatMode, rateBp: number) {
  if (!Number.isInteger(amount) || amount < 0) throw new Error('amount must be non-negative integer halalas');
  if (mode === 'EXEMPT' || rateBp === 0) return { net: amount, vat: 0, total: amount };
  if (mode === 'EXCLUSIVE') {
    const vat = divRound(amount * rateBp, 10000);
    return { net: amount, vat, total: amount + vat };
  }
  const net = divRound(amount * 10000, 10000 + rateBp);
  return { net, vat: amount - net, total: amount };
}

/** قسمة مع تقريب نصف لأعلى للأعداد الموجبة */
export function divRound(a: number, b: number): number {
  return Math.floor((a * 2 + b) / (2 * b));
}

/**
 * يوزّع مبلغًا على أوزان بطريقة الباقي الأكبر بحيث يساوي المجموع المبلغ تمامًا.
 */
export function splitByWeights(total: number, weights: number[]): number[] {
  const W = weights.reduce((a, b) => a + b, 0);
  if (W <= 0) throw new Error('weights must sum > 0');
  const raw = weights.map((w) => (total * w) / W);
  const base = raw.map(Math.floor);
  let rem = total - base.reduce((a, b) => a + b, 0);
  const order = raw.map((r, i) => ({ i, f: r - Math.floor(r) })).sort((a, b) => b.f - a.f || a.i - b.i);
  for (let k = 0; rem > 0; k++, rem--) base[order[k % order.length].i]++;
  return base;
}

/**
 * يوزّع مبلغ مصروف على أيام فترة الخدمة بالتساوي (توزيع لمبلغ محدد، وليس افتراض تسعير).
 * يرجع نصيب الأيام [k0..k1) من أصل n يوم. الأيام الأولى تأخذ الهللات الباقية.
 */
export function dayShare(total: number, n: number, k0: number, k1: number): number {
  if (n <= 0 || k1 <= k0) return 0;
  const base = Math.floor(total / n);
  const r = total - base * n; // أول r أيام تأخذ هللة زيادة
  const extra = Math.max(0, Math.min(k1, r) - Math.min(k0, r));
  return base * (k1 - k0) + extra;
}

/** أقصى مبلغ لسجل واحد: 10 ملايين ريال بالهللات. يبقى المجموع داخل مدى العمود الصحيح، ويمنع صفرًا زائدًا بالخطأ. */
export const MAX_AMOUNT = 1_000_000_000;
export const amountTooBig = () => new DomainError('المبلغ أكبر من الحد المسموح لسجل واحد (10,000,000 ر.س). راجع الرقم.', 'The amount is above the limit for one record (SAR 10,000,000). Check the number.', 'AMOUNT_TOO_BIG');

export function parseSar(input: string): number | null {
  const raw = String(input ?? '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/\s/g, '').replace('٫', '.').replace(/٬/g, ',');
  // الفاصلة تُقبل فاصلًا للآلاف فقط (1,250.50). «1250,50» تُرفض بدل أن تُقرأ 125050 ريالًا
  if (raw.includes(',') && !/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(raw)) return null;
  const s = raw.replace(/,/g, '');
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const [i, f = ''] = s.split('.');
  const v = Number(i) * 100 + Number((f + '00').slice(0, 2));
  return Number.isSafeInteger(v) ? v : null;
}

export function fmtSar(h: number | null | undefined, locale: 'ar' | 'en' = 'ar', withUnit = true): string {
  if (h == null) return '—';
  const n = (h / 100).toLocaleString(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return withUnit ? (locale === 'ar' ? `${n} ر.س` : `SAR ${n}`) : n;
}
