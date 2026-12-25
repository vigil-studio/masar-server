import { arDays, arHours } from '@/lib/text';
import type { Locale } from '@/lib/i18n';

export function fmtDuration(ms: number, locale: Locale) {
  const h = Math.round(ms / 3600_000);
  if (h < 48) return locale === 'ar' ? arHours(h) : `${h} h`;
  const d = Math.floor(h / 24), r = h % 24;
  return locale === 'ar' ? `${arDays(d)}${r ? ` و${arHours(r)}` : ''}` : `${d} d${r ? ` ${r} h` : ''}`;
}
