import { PLink } from './PLink';
import { CalendarDays, ChevronDown } from 'lucide-react';
import { addDays, monthRange, todayRiyadh } from '@/lib/time';
import { fmtDay, type Locale } from '@/lib/i18n';

/** اسم الفترة: «نوفمبر 2026» إذا كانت شهرًا كاملًا، وإلا من–إلى. */
export function periodLabel(from: string, to: string, locale: Locale) {
  const m = monthRange(from);
  if (m.from === from && m.to === to) return new Date(from + 'T00:00:00Z').toLocaleDateString(locale === 'ar' ? 'ar-SA-u-ca-gregory-nu-latn' : 'en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' });
  return `${fmtDay(from, locale)} – ${fmtDay(to, locale)}`;
}

/**
 * اختيار الفترة: ثلاثة اختصارات ظاهرة، والتواريخ المخصصة خلف «مخصص».
 * نموذج GET بلا JavaScript.
 */
export function Period({ path, from, to, t, extra = {} }: { path: string; from: string; to: string; t: (a: string, e: string) => string; extra?: Record<string, string> }) {
  const today = todayRiyadh();
  const cur = monthRange(today);
  const prev = monthRange(addDays(cur.from, -1));
  const q = (f: string, tt: string) => `${path}?${new URLSearchParams({ ...extra, from: f, to: tt })}`;
  const presets = [
    { label: t('هذا الشهر', 'This month'), ...cur },
    { label: t('الشهر السابق', 'Last month'), ...prev },
    { label: t('90 يومًا', '90 days'), from: addDays(today, -89), to: today },
  ];
  const custom = !presets.some((p) => p.from === from && p.to === to);
  return (
    <div className="period" role="group" aria-label={t('فترة التكلفة', 'Cost period')}>
      <CalendarDays size={16} strokeWidth={1.75} className="ic" aria-hidden="true" />
      <div className="seg">
        {presets.map((p) => (
          <PLink key={p.label} href={q(p.from, p.to)} scroll={false} aria-current={p.from === from && p.to === to ? 'true' : undefined}>{p.label}</PLink>
        ))}
      </div>
      <details className="period-custom">
        <summary aria-current={custom ? 'true' : undefined}>{custom ? periodLabel(from, to, t('ar', 'en') as Locale) : t('مخصص', 'Custom')}<ChevronDown size={14} aria-hidden="true" /></summary>
        <form method="get" action={path} className="period-pop">
          {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <label className="field"><span className="small">{t('من', 'From')}</span><input type="date" name="from" defaultValue={from} required /></label>
          <label className="field"><span className="small">{t('إلى', 'To')}</span><input type="date" name="to" defaultValue={to} required /></label>
          <button className="btn small" type="submit">{t('عرض الفترة', 'Show period')}</button>
        </form>
      </details>
    </div>
  );
}
