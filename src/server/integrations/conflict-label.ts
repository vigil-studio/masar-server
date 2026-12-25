import { fmtTime, makeT, type Locale } from '@/lib/i18n';
import { PROVIDER, lbl } from '@/lib/labels';
import { fmtSar } from '@/lib/money';

/**
 * نص خيار «أبقِ هذا السجل» في التعارض: ترتيبه في الجدول وبياناته هو، فلا يتطابق خياران ولو كانا من المزوّد نفسه وبالوقت نفسه.
 * يظهر لمن يحسم فقط، وهو المالك، وهو يرى المبالغ.
 */
export function keepRecordLabel(x: { provider: string; amount: number; quantityMl: number | null; at: Date }, index: number, locale: Locale): string {
  const t = makeT(locale);
  return [
    index === 0 ? t('عملية واحدة، أبقِ السجل الأول', 'Same transaction, keep the first record') : t('عملية واحدة، أبقِ السجل الثاني', 'Same transaction, keep the second record'),
    lbl(PROVIDER, x.provider, locale), fmtSar(x.amount, locale), x.quantityMl == null ? null : `${+(x.quantityMl / 1000).toFixed(2)} ${t('لتر', 'L')}`, fmtTime(x.at, locale),
  ].filter(Boolean).join(' · ');
}
