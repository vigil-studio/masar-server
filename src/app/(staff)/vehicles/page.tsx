import Link from 'next/link';
import { notFound } from 'next/navigation';
import { ArrowRight, List, MapPin } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { displayStatus, lbl, ORDERS_STATUS, OWNERSHIP } from '@/lib/labels';
import { todayRiyadh, dayOf, parsePeriod } from '@/lib/time';
import { computeCosts } from '@/server/costs';
import { demoPosition } from '@/server/alerts';
import { vehiclesWithCustody, activeContractFor } from '@/server/views';
import { Head } from '@/components/ui';
import { Period } from '@/components/Period';
import { DemoMap } from '@/components/DemoMap';
import { Drawer } from '@/components/Drawer';
import { VehicleList, fleetState, type ListVehicle } from '@/components/fleet';

/** الأسطول: بحث وفلاتر، وتبديل بين «قائمة» و«خريطة»، والضغط على السيارة يفتح ملخصًا سريعًا */
export default async function Fleet({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const N = nf(locale);
  const sp = await searchParams;
  const archived = sp.archived === '1';
  const own = ['RENTED', 'OWNED'].includes(sp.own) ? sp.own : '';
  const canMap = ctx.perms.has('map.view');
  const view = canMap && sp.view === 'map' ? 'map' : 'list';
  const canCost = ctx.perms.has('costs.view');
  const { from, to } = parsePeriod(sp);
  const all = await vehiclesWithCustody(ctx, { includeArchived: archived });
  const vs = all.filter((v) => (archived ? v.archived : true) && (!own || v.ownership === own));
  const costs = canCost ? await computeCosts(ctx.user.companyId, from, to, vs.map((v) => v.id)) : null;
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

  const keep: Record<string, string> = {
    ...(own ? { own } : {}), ...(archived ? { archived: '1' } : {}), ...(view === 'map' ? { view } : {}),
    ...(canCost && (sp.from || sp.to) ? { from, to } : {}),
  };
  const state: Record<string, string> = { ...keep, ...(sp.q ? { q: sp.q } : {}), ...(sp.status ? { status: sp.status } : {}), ...(sp.sort ? { sort: sp.sort } : {}) };
  const url = (o: Record<string, string | null>) => {
    const u = new URLSearchParams(state);
    for (const [k, v] of Object.entries(o)) { if (v == null) u.delete(k); else u.set(k, v); }
    const s = u.toString();
    return `/vehicles${s ? `?${s}` : ''}`;
  };

  // الملخص السريع
  const carId = Number(sp.car);
  const car = Number.isInteger(carId) ? vs.find((v) => v.id === carId) : undefined;
  let quick: React.ReactNode = null;
  if (car) {
    const c = costs?.get(car.id);
    const st = fleetState(car.opStatus, car.custody?.status);
    const ds = displayStatus(car.opStatus, car.custody?.status);
    const contract = activeContractFor(car.contractLinks, today);
    const r = lastBy.get(car.id);
    const open = (ctx.perms.has('issues.view') || ctx.perms.has('issues.manage')) ? await prisma.issue.count({ where: { vehicleId: car.id, stage: { kind: { in: ['OPEN', 'WORKING'] } } } }) : null;
    const file = (tab?: string) => `/vehicles/${car.id}?${new URLSearchParams({ ...(sp.from || sp.to ? { from, to } : {}), ...(tab ? { tab } : {}) })}`;
    quick = (
      <Drawer label={t(`ملخص السيارة ${car.code}`, `Vehicle ${car.code} summary`)} closeHref={url({ car: null })} closeLabel={t('إغلاق', 'Close')}>
        <div className={`q-head st-${st}`}>
          <span className="q-num">{car.code}</span>
          <div><span className="plate-tag">{car.plate}</span><small>{car.make} {car.model} · {car.year}</small><span className="v-state"><i className="dot" aria-hidden="true" />{ds[locale]}</span></div>
        </div>
        <p className="q-driver">{car.custody ? <><b>{car.custody.driver.name}</b> <small className="ltr">{car.custody.driver.driverCode}</small></> : <span className="muted">{t('بلا مندوب', 'Unassigned')}</span>}</p>
        {c && (
          <div className="q-cost">
            <span className="q-label">{t('لكل طلب', 'Per order')} <small>· {fmtDay(from, locale)} – {fmtDay(to, locale)}</small></span>
            {c.perOrder != null
              ? <><b className="q-po">{fmtSar(c.perOrder, locale, false)} <small>{t('ر.س', 'SAR')}</small></b><small className="q-eq">{fmtSar(c.net, locale)} ÷ {N.format(c.orders.matched)} {t('طلب', 'orders')}</small></>
              : <><b className="q-po muted">{t('غير متاح', 'Not available')}</b><small className="q-eq">{t('الصافي', 'Net')} {fmtSar(c.net, locale)} · {lbl(ORDERS_STATUS, c.orders.status, locale)}</small></>}
          </div>
        )}
        <dl className="q-facts">
          <div><dt>{t('العداد', 'Odometer')}</dt><dd>{r ? <>{r.value.toLocaleString('en-US')} <small>{t('كم', 'km')}</small></> : '—'}</dd></div>
          <div><dt>{t('نهاية العقد', 'Contract ends')}</dt><dd>{contract ? fmtDay(contract.endDate, locale) : car.ownership === 'OWNED' ? lbl(OWNERSHIP, car.ownership, locale) : '—'}</dd></div>
          {open != null && <div><dt>{t('بلاغات مفتوحة', 'Open issues')}</dt><dd>{N.format(open)}</dd></div>}
        </dl>
        <Link className="btn dark block" href={file()}>{t('الملف الكامل', 'Full file')}<ArrowRight size={17} className="flip" aria-hidden="true" /></Link>
        <nav className="q-links" aria-label={t('أقسام الملف', 'File sections')}>
          {contract && <Link href={file('contract')}>{t('العقد', 'Contract')}</Link>}
          {open != null && <Link href={file('issues')}>{t('البلاغات', 'Issues')}</Link>}
          <Link href={file('custody')}>{t('العهد', 'Custody')}</Link>
          {canCost && <Link href={file('expenses')}>{t('المصاريف', 'Expenses')}</Link>}
        </nav>
      </Drawer>
    );
  }

  const ownFilter = (
    <label className="sort"><span className="sr-only">{t('الملكية', 'Ownership')}</span>
      <select name="own" defaultValue={own} aria-label={t('الملكية', 'Ownership')}>
        <option value="">{t('كل الملكيات', 'All ownership')}</option>
        <option value="RENTED">{t('مستأجرة', 'Rented')}</option>
        <option value="OWNED">{t('مملوكة', 'Owned')}</option>
      </select>
    </label>
  );
  const points = vs.filter((v) => !v.archived).map((v) => { const p = demoPosition(v.id); const s = displayStatus(v.opStatus, v.custody?.status ?? null); return { id: v.id, code: v.code, plate: v.plate, lat: p.lat, lng: p.lng, status: s[locale], tone: s.tone ?? 'info', driver: v.custody?.driver.name ?? null }; });
  const mapCar = (() => { const u = new URLSearchParams(state); u.delete('car'); u.set('car', ''); return `/vehicles?${u.toString()}`; })();

  return (
    <>
      <Head
        title={archived ? t('السيارات المؤرشفة', 'Archived vehicles') : t('الأسطول', 'Fleet')}
        actions={<>
          {canMap && (
            <div className="seg view-toggle" role="group" aria-label={t('طريقة العرض', 'View')}>
              <Link href={url({ view: null, car: null })} aria-current={view === 'list' ? 'true' : undefined}><List size={16} aria-hidden="true" />{t('قائمة', 'List')}</Link>
              <Link href={url({ view: 'map', car: null })} aria-current={view === 'map' ? 'true' : undefined}><MapPin size={16} aria-hidden="true" />{t('خريطة', 'Map')}</Link>
            </div>
          )}
          {canCost && view === 'list' && <Period path="/vehicles" from={from} to={to} t={t} extra={Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'from' && k !== 'to'))} />}
          {ctx.perms.has('vehicles.manage') && <Link className="btn primary" href="/vehicles/new">{t('إضافة سيارة', 'Add vehicle')}</Link>}
        </>}
      />
      <div className="f-stage" key={view}>
        {view === 'list' ? (
          <VehicleList path="/vehicles" vehicles={list} costs={costs} sp={sp} locale={locale} t={t} keep={keep}
            title={t('السيارات', 'Vehicles')} extraHead={t('العداد والعقد', 'Odometer & contract')}
            quick={(id) => url({ car: String(id) })}
            filters={<>{ownFilter}<Link className="flt" href={url({ archived: archived ? null : '1', car: null })} aria-current={archived ? 'true' : undefined}>{t('المؤرشفة', 'Archived')}</Link></>} />
        ) : (
          <figure className="fmap">
            <DemoMap points={points} carHref={mapCar} t={{ label: t('تتبّع تجريبي — ليس موقعًا حيًا', 'Demo tracking — not a live location'), fail: t('تعذّر تحميل الخريطة (قد يكون الاتصال بالإنترنت غير متاح). استخدم عرض القائمة.', 'The map could not load (internet may be unavailable). Use the list view.'), driver: t('المندوب', 'Driver'), none: t('بلا مندوب', 'No driver'), loading: t('جارٍ تحميل الخريطة…', 'Loading map…') }} />
            <figcaption><b>{t('تتبّع تجريبي — ليس موقعًا حيًا', 'Demo tracking — not a live location')}</b> · {t('يتاح التتبّع الفعلي عند توفر مزوّد خدمة يدعم الربط عبر API ومنح صلاحية الوصول.', 'Live tracking becomes available once a service provider supports API integration and grants access.')}</figcaption>
            <ul className="pin-list" aria-label={t('السيارات على الخريطة', 'Vehicles on the map')}>
              {points.map((p) => <li key={p.id}><Link href={url({ car: String(p.id) })} scroll={false}><b>{p.code}</b> <span>{p.status}</span></Link></li>)}
            </ul>
          </figure>
        )}
      </div>
      {quick}
    </>
  );
}
