import Link from 'next/link';
import { addDays, monthRange, todayRiyadh } from '@/lib/time';

/** اختيار الفترة: نموذج GET بلا JavaScript، مع اختصارات */
export function Period({ path, from, to, t, extra = {} }: { path: string; from: string; to: string; t: (a: string, e: string) => string; extra?: Record<string, string> }) {
  const today = todayRiyadh();
  const cur = monthRange(today);
  const prev = monthRange(addDays(cur.from, -1));
  const q = (f: string, tt: string) => `${path}?${new URLSearchParams({ ...extra, from: f, to: tt })}`;
  const presets = [
    { label: t('الشهر الحالي', 'This month'), ...cur },
    { label: t('الشهر السابق', 'Last month'), ...prev },
    { label: t('آخر 90 يومًا', 'Last 90 days'), from: addDays(today, -89), to: today },
  ];
  return (
    <form method="get" action={path} className="row" aria-label={t('الفترة', 'Period')}>
      {Object.entries(extra).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
      <label className="field" style={{ width: 150 }}>
        <span className="sr-only">{t('من', 'From')}</span>
        <input type="date" name="from" defaultValue={from} aria-label={t('من', 'From')} />
      </label>
      <span className="muted">→</span>
      <label className="field" style={{ width: 150 }}>
        <span className="sr-only">{t('إلى', 'To')}</span>
        <input type="date" name="to" defaultValue={to} aria-label={t('إلى', 'To')} />
      </label>
      <button className="btn small" type="submit">{t('عرض', 'Apply')}</button>
      <div className="pill-filter">
        {presets.map((p) => (
          <Link key={p.label} href={q(p.from, p.to)} aria-current={p.from === from && p.to === to ? 'true' : undefined}>{p.label}</Link>
        ))}
      </div>
    </form>
  );
}
