import { driverCtx } from '@/lib/current';
import { getT, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { CUSTODY_STATUS, lbl } from '@/lib/labels';
import { Badge, Change, Empty } from '@/components/ui';

export default async function History() {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const N = nf(locale);
  if (!ctx.perms.has('driver.history')) return <Empty title={t('السجل غير متاح لحسابك', 'History is not available for your account')} />;
  const list = await prisma.custody.findMany({ where: { driverId: ctx.user.id, status: { not: 'CANCELLED' } }, include: { vehicle: true }, orderBy: { assignedAt: 'desc' }, take: 50 });
  const readings = await prisma.odometerReading.findMany({ where: { byId: ctx.user.id, supersededById: null }, include: { vehicle: true }, orderBy: { at: 'desc' }, take: 20 });
  return (
    <>
      <h1>{t('سجلّي', 'My history')}</h1>
      <div className="driver-wrap">
      <section className="card">
        <h2>{t('العهد', 'Custody')}</h2>
        {list.length === 0 ? <p className="muted small">{t('لا يوجد', 'None')}</p> : <ul className="timeline">{list.map((c) => (
          <li key={c.id}><div><b>{c.vehicle.code}</b> <Badge tone={CUSTODY_STATUS[c.status]?.tone}>{lbl(CUSTODY_STATUS, c.status, locale)}</Badge></div>
            <div className="small">{(() => { const a = c.startAt ? fmtTime(c.startAt, locale) : t('بانتظار الاستلام', 'Awaiting pickup'); return c.endAt ? <Change from={a} to={fmtTime(c.endAt, locale)} locale={locale} /> : a; })()}</div>
            {c.pickupOdometer != null && <div className="tiny muted">{t('العداد', 'Odometer')}: {c.returnOdometer != null ? <Change from={N.format(c.pickupOdometer)} to={N.format(c.returnOdometer)} locale={locale} /> : N.format(c.pickupOdometer)}</div>}
          </li>))}</ul>}
      </section>
      <section className="card">
        <h2>{t('قراءات العداد', 'Odometer readings')}</h2>
        {readings.length === 0 ? <p className="muted small">{t('لا يوجد', 'None')}</p> : <ul className="drv-list flat">{readings.map((r) => <li key={r.id} className="row between small"><span>{r.vehicle.code} · <span className="ltr">{N.format(r.value)}</span></span><span className="muted tiny">{fmtTime(r.at, locale)}</span></li>)}</ul>}
      </section>
      </div>
    </>
  );
}
