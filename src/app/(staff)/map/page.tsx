import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { vehiclesWithCustody } from '@/server/views';
import { demoPosition } from '@/server/alerts';
import { displayStatus } from '@/lib/labels';
import { Head } from '@/components/ui';
import { DemoMap } from '@/components/DemoMap';

export default async function MapPage() {
  const ctx = await staffCtx();
  if (!ctx.perms.has('map.view')) notFound();
  const { t, locale } = await getT();
  const vs = (await vehiclesWithCustody(ctx)).filter((v) => !v.archived);
  const points = vs.map((v) => { const p = demoPosition(v.id); const s = displayStatus(v.opStatus, v.custody?.status ?? null); return { id: v.id, code: v.code, plate: v.plate, lat: p.lat, lng: p.lng, status: s[locale], tone: s.tone ?? 'info', driver: v.custody?.driver.name ?? null }; });
  return (
    <>
      <Head title={t('الخريطة', 'Map')} />
      <div className="notice bad" role="note" style={{ marginBottom: 10 }}><b>{t('تتبّع تجريبي — ليس موقعًا حيًا', 'Demo tracking — not a live location')}</b></div>
      <p className="small" style={{ marginTop: 0 }}>{t('يتاح التتبّع الفعلي عند توفر مزوّد خدمة يدعم الربط عبر API ومنح صلاحية الوصول.', 'Live tracking becomes available once a service provider supports API integration and grants access.')}</p>
      <DemoMap points={points} t={{ label: t('تتبّع تجريبي — ليس موقعًا حيًا', 'Demo tracking — not a live location'), fail: t('تعذّر تحميل الخريطة (قد يكون الاتصال بالإنترنت غير متاح). القائمة أدناه تعرض المواقع التجريبية.', 'The map could not load (internet may be unavailable). The list below shows the demo positions.'), driver: t('المندوب', 'Driver'), none: t('بلا مندوب', 'No driver'), loading: t('جارٍ تحميل الخريطة…', 'Loading map…') }} />
      <section className="card flush mt">
        <div className="table-wrap"><table>
          <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('الحالة', 'Status')}</th><th>{t('المندوب', 'Driver')}</th><th className="ltr">{t('موقع تجريبي', 'Demo position')}</th></tr></thead>
          <tbody>{points.map((p) => <tr key={p.id}><td className="strong">{p.code} <span className="muted small">{p.plate}</span></td><td className="small">{p.status}</td><td className="small">{p.driver ?? '—'}</td><td className="tiny muted ltr">{p.lat}, {p.lng}</td></tr>)}</tbody>
        </table></div>
      </section>
    </>
  );
}
