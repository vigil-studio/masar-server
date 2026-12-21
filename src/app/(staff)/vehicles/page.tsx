import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { lbl, OWNERSHIP } from '@/lib/labels';
import { todayRiyadh, dayOf } from '@/lib/time';
import { vehiclesWithCustody, activeContractFor } from '@/server/views';
import { Head } from '@/components/ui';
import { VehicleList, type ListVehicle } from '@/components/fleet';

export default async function Vehicles({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const archived = sp.archived === '1';
  const own = sp.own ?? '';
  const all = await vehiclesWithCustody(ctx, { includeArchived: archived });
  const vs = all.filter((v) => (archived ? v.archived : true) && (!own || v.ownership === own));
  const today = todayRiyadh();
  const last = await prisma.odometerReading.findMany({ where: { vehicleId: { in: vs.map((v) => v.id) }, supersededById: null }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
  const lastBy = new Map<number, (typeof last)[number]>();
  for (const r of last) if (!lastBy.has(r.vehicleId)) lastBy.set(r.vehicleId, r);
  const list: ListVehicle[] = vs.map((v) => {
    const c = activeContractFor(v.contractLinks, today);
    const r = lastBy.get(v.id);
    return {
      ...v,
      extra: (
        <>
          <span>{r ? <><b>{r.value.toLocaleString('en-US')}</b> <small>{t('كم', 'km')} · {fmtDay(dayOf(r.at), locale)}</small></> : <span className="none">{t('لا قراءة عداد', 'No odometer reading')}</span>}</span>
          <small>{c ? <>{t('العقد', 'Contract')} <span className="ltr">{c.number}</span> · {t('ينتهي', 'ends')} {fmtDay(c.endDate, locale)}</> : v.ownership === 'OWNED' ? lbl(OWNERSHIP, v.ownership, locale) : t('لا يوجد عقد ساري', 'No active contract')}{v.archived ? ` · ${t('مؤرشفة', 'Archived')}` : ''}</small>
        </>
      ),
    };
  });
  const keep: Record<string, string> = { ...(own ? { own } : {}), ...(archived ? { archived: '1' } : {}) };
  return (
    <>
      <Head
        title={t('السيارات', 'Vehicles')}
        sub={t('الحالة التشغيلية منفصلة عن العهدة.', 'Operational status is separate from custody.')}
        actions={<>
          <nav className="chips" aria-label={t('الملكية', 'Ownership')}>
            {[['', t('الكل', 'All')], ['RENTED', t('مستأجرة', 'Rented')], ['OWNED', t('مملوكة', 'Owned')]].map(([k, l]) => (
              <Link key={k} className="chip" href={`/vehicles?${new URLSearchParams({ ...(k ? { own: k } : {}), ...(archived ? { archived: '1' } : {}) })}`} aria-current={own === k ? 'true' : undefined}>{l}</Link>
            ))}
            <Link className="chip" href={`/vehicles?${new URLSearchParams({ ...(own ? { own } : {}), ...(archived ? {} : { archived: '1' }) })}`} aria-current={archived ? 'true' : undefined}>{t('المؤرشفة', 'Archived')}</Link>
          </nav>
          {ctx.perms.has('vehicles.manage') && <Link className="btn primary" href="/vehicles/new">{t('إضافة سيارة', 'Add vehicle')}</Link>}
        </>}
      />
      <VehicleList path="/vehicles" vehicles={list} costs={null} sp={sp} locale={locale} t={t} keep={keep} title={archived ? t('السيارات المؤرشفة', 'Archived vehicles') : t('كل السيارات', 'All vehicles')} extraHead={t('العداد والعقد', 'Odometer & contract')} />
    </>
  );
}
