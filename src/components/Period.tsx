import Link from 'next/link';
import { addDays, monthRange, todayRiyadh } from '@/lib/time';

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
    { label: t('٩٠ يومًا', '90 days'), from: addDays(today, -89), to: today },
  ];
  const custom = !presets.some((p) => p.from === from && p.to === to);
  return (
    <div className="period" role="group" aria-label={t('الفترة', 'Period')}>
      <div className="seg">
        {presets.map((p) => (
          <Link key={p.label} href={q(p.from, p.to)} aria-current={p.from === from && p.to === to ? 'true' : undefined}>{p.label}</Link>
        ))}
      </div>
      <details className="period-custom" open={custom || undefined}>
        <summary aria-current={custom ? 'true' : undefined}>{t('مخصص', 'Custom')}</summary>
        <form method="get" action={path} className="period-form">
          {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
          <input type="date" name="from" defaultValue={from} aria-label={t('من', 'From')} />
          <span aria-hidden="true">←</span>
          <input type="date" name="to" defaultValue={to} aria-label={t('إلى', 'To')} />
          <button className="btn small" type="submit">{t('عرض', 'Apply')}</button>
        </form>
      </details>
    </div>
  );
}
