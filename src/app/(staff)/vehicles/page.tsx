import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { displayStatus, lbl, OWNERSHIP } from '@/lib/labels';
import { todayRiyadh, dayOf } from '@/lib/time';
import { vehiclesWithCustody, activeContractFor } from '@/server/views';
import { Badge, Empty, Head, VCode } from '@/components/ui';

export default async function Vehicles({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const archived = sp.archived === '1';
  const q = (sp.q ?? '').trim().toLowerCase();
  const own = sp.own ?? '';
  const all = await vehiclesWithCustody(ctx, { includeArchived: archived });
  const vs = all.filter((v) => (archived ? v.archived : true) && (!own || v.ownership === own) && (!q || `${v.code} ${v.plate} ${v.make} ${v.model} ${v.custody?.driver.name ?? ''}`.toLowerCase().includes(q)));
  const today = todayRiyadh();
  const last = await prisma.odometerReading.findMany({ where: { vehicleId: { in: vs.map((v) => v.id) }, supersededById: null }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
  const lastBy = new Map<number, (typeof last)[number]>();
  for (const r of last) if (!lastBy.has(r.vehicleId)) lastBy.set(r.vehicleId, r);
  return (
    <>
      <Head
        title={t('السيارات', 'Vehicles')}
        sub={t('الحالة التشغيلية منفصلة عن العهدة: تغيير إحداهما لا يمحو الأخرى.', 'Operational status is separate from custody: changing one never erases the other.')}
        actions={ctx.perms.has('vehicles.manage') && <Link className="btn primary" href="/vehicles/new">{t('إضافة سيارة', 'Add vehicle')}</Link>}
      />
      <form className="row" method="get" action="/vehicles" style={{ marginBottom: 12 }}>
        <input name="q" defaultValue={sp.q ?? ''} placeholder={t('بحث', 'Search')} aria-label={t('بحث', 'Search')} style={{ width: 220 }} />
        <select name="own" defaultValue={own} aria-label={t('الملكية', 'Ownership')} style={{ width: 160 }}>
          <option value="">{t('كل أنواع الملكية', 'All ownership')}</option>
          <option value="RENTED">{t('مستأجرة', 'Rented')}</option>
          <option value="OWNED">{t('مملوكة', 'Owned')}</option>
        </select>
        <label className="check"><input type="checkbox" name="archived" value="1" defaultChecked={archived} /> {t('المؤرشفة فقط', 'Archived only')}</label>
        <button className="btn small">{t('تصفية', 'Filter')}</button>
      </form>
      <section className="card flush">
        {vs.length === 0 ? <Empty title={t('لا توجد سيارات', 'No vehicles')} /> : (
          <div className="table-wrap">
            <table>
              <thead><tr>
                <th>{t('السيارة', 'Vehicle')}</th><th>{t('النوع', 'Type')}</th><th>{t('الحالة', 'Status')}</th><th>{t('المندوب', 'Driver')}</th>
                <th className="hide-m">{t('العقد', 'Contract')}</th><th className="num hide-m">{t('آخر عداد', 'Last odometer')}</th>
              </tr></thead>
              <tbody>
                {vs.map((v) => {
                  const s = displayStatus(v.opStatus, v.custody?.status);
                  const c = activeContractFor(v.contractLinks, today);
                  const r = lastBy.get(v.id);
                  return (
                    <tr key={v.id}>
                      <td><Link className="rowlink" href={`/vehicles/${v.id}`}><VCode code={v.code} plate={v.plate} /></Link></td>
                      <td className="small">{v.make} {v.model} {v.year}<div className="muted tiny">{lbl(OWNERSHIP, v.ownership, locale)}</div></td>
                      <td><Badge tone={s.tone}>{s[locale]}</Badge>{v.archived && <> <Badge tone="info">{t('مؤرشفة', 'Archived')}</Badge></>}</td>
                      <td>{v.custody?.driver.name ?? <span className="muted">—</span>}</td>
                      <td className="hide-m small">{c ? <Link href={`/contracts/${c.id}`}>{c.number}</Link> : <span className="muted">{v.ownership === 'OWNED' ? t('مملوكة', 'Owned') : t('لا يوجد عقد ساري', 'No active contract')}</span>}{c && <div className="muted tiny">{t('ينتهي', 'Ends')} {fmtDay(c.endDate, locale)}</div>}</td>
                      <td className="num hide-m">{r ? <>{r.value.toLocaleString('en-US')} <span className="muted tiny">{t('كم', 'km')}</span><div className="muted tiny">{fmtDay(dayOf(r.at), locale)}</div></> : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </>
  );
}
