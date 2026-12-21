import { cookies } from 'next/headers';
export type Locale = 'ar' | 'en';

export async function getLocale(): Promise<Locale> {
  const c = await cookies();
  return c.get('masar_lang')?.value === 'en' ? 'en' : 'ar';
}
export function makeT(locale: Locale) {
  return (ar: string, en: string) => (locale === 'ar' ? ar : en);
}
export async function getT() {
  const locale = await getLocale();
  return { locale, t: makeT(locale), dir: locale === 'ar' ? 'rtl' : 'ltr' } as const;
}
export function nf(locale: Locale) {
  return new Intl.NumberFormat(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US');
}
export function fmtDay(day: string | null | undefined, locale: Locale) {
  if (!day) return '—';
  const d = new Date(day + 'T00:00:00Z');
  return d.toLocaleDateString(locale === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
}
export function fmtTime(d: Date | null | undefined, locale: Locale) {
  if (!d) return '—';
  return d.toLocaleString(locale === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', {
    timeZone: 'Asia/Riyadh', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
  });
}
