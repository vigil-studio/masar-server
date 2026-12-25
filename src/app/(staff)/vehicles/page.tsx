import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Info, List, Map as MapIcon } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { CUSTODY_STATUS, displayStatus, lbl, OP_STATUS, ORDERS_STATUS, OWNERSHIP } from '@/lib/labels';
import { todayRiyadh, dayOf, parsePeriod } from '@/lib/time';
import { computeCosts } from '@/server/costs';
import { demoPosition } from '@/server/alerts';
import { fleetPositions } from '@/server/integrations/runner';
import { fleetReadings } from '@/server/odometer';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { vehiclesWithCustody, activeContractFor } from '@/server/views';
import { Head } from '@/components/ui';
import { Period, periodLabel } from '@/components/Period';
import { DemoMap } from '@/components/DemoMap';
import { Drawer } from '@/components/Drawer';
import { AutoSelect } from '@/components/AutoSelect';
import { CostBar, Num } from '@/components/CostChart';
import { FleetBar, VehicleRows, carsWord, filterFleet, readFleetQuery, type ListVehicle } from '@/components/fleet';

/** الأسطول: سطح واحد فيه تبويبات الحالة، ثم البحث والترتيب، ثم الصفوف أو الخريطة. الضغط على السيارة يفتح ملخصًا جانبيًا. */
export default async function Fleet({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.view')) notFound();
  const { t, locale } = await getT();
  const N = nf(locale);
  const sp = flat(await searchParams);
  const archived = sp.archived === '1';
  const own = ['RENTED', 'OWNED'].includes(sp.own) ? sp.own : '';
  const canMap = ctx.perms.has('map.view');
  const view = canMap && sp.view === 'map' ? 'map' : 'list';
  const canCost = ctx.perms.has('costs.view');
  const { from, to } = parsePeriod(sp);
  const all = await vehiclesWithCustody(ctx, { includeArchived: archived });
  const vs = all.filter((v) => (archived ? v.archived : true) && (!own || v.ownership === own));
  const costs = canCost ? await computeCosts(ctx.user.companyId, from, to, vs.map((v) => v.id)) : null;
  const hasPO = !!costs && [...costs.values()].some((c) => c.perOrder != null);
  const today = todayRiyadh();
  const lastBy = await fleetReadings(ctx.user.companyId);
  const list: (ListVehicle & (typeof vs)[number])[] = vs.map((v) => { const r = lastBy.get(v.id)?.last; return { ...v, odo: r ? { value: r.value, day: dayOf(r.at) } : null }; });
  const rows = filterFleet(list, costs, readFleetQuery(sp, canCost, hasPO));
  const pg = paging(sp, rows.length, 50);

  const keep: Record<string, string> = {
    ...(own ? { own } : {}), ...(archived ? { archived: '1' } : {}), ...(view === 'map' ? { view } : {}),
    ...(canCost && (sp.from || sp.to) ? { from, to } : {}),
  };
  const state: Record<string, string> = { ...keep, ...(sp.q ? { q: sp.q } : {}), ...(sp.status ? { status: sp.status } : {}), ...(sp.sort ? { sort: sp.sort } : {}) };
  const url = (o: Record<string, string | null>) => {
    const u = new URLSearchParams(state);
    if (pg.page > 1) u.set('page', String(pg.page));
    for (const [k, v] of Object.entries(o)) { if (v == null) u.delete(k); else u.set(k, v); }
    const s = u.toString();
    return `/vehicles${s ? `?${s}` : ''}`;
  };

  // الملخص الجانبي: نفس ترتيب ملف السيارة مختصرًا
  const carId = Number(sp.car);
  const car = Number.isInteger(carId) ? list.find((v) => v.id === carId) : undefined;
  let quick: React.ReactNode = null;
  if (car) {
    const c = costs?.get(car.id);
    const contract = activeContractFor(car.contractLinks, today);
    const open = (ctx.perms.has('issues.view') || ctx.perms.has('issues.manage')) ? await prisma.issue.count({ where: { vehicleId: car.id, stage: { kind: { in: ['OPEN', 'WORKING'] } } } }) : null;
    const file = (tab?: string) => `/vehicles/${car.id}?${new URLSearchParams({ ...(sp.from || sp.to ? { from, to } : {}), ...(tab ? { tab } : {}) })}`;
    const more = (tab: string, what: string) => <Link className="link" href={file(tab)} aria-label={t(`تفاصيل ${what}`, `${what} details`)}>{t('تفاصيل', 'Details')}</Link>;
    quick = (
      <Drawer label={t(`ملخص السيارة ${car.code}`, `Vehicle ${car.code} summary`)} closeHref={url({ car: null })} closeLabel={t('إغلاق', 'Close')}>
        <div className={`quick ${car.opStatus === 'ACTIVE' ? 'st-working' : 'st-stopped'}`}>
          <header className="q-head"><h2 className="q-num">{t(`السيارة ${car.code}`, `Vehicle ${car.code}`)}</h2><p><bdi>{car.make} {car.model} {car.year}</bdi> · <bdi>{car.plate}</bdi></p></header>
          <dl className="fields">
            <div><dt>{t('الحالة التشغيلية', 'Operational status')}</dt><dd><span><i className="dot" aria-hidden="true" /> {lbl(OP_STATUS, car.opStatus, locale)}</span></dd></div>
            <div><dt>{t('المندوب', 'Driver')}</dt><dd><span>{car.custody ? <><b>{car.custody.driver.name}</b><small>{lbl(CUSTODY_STATUS, car.custody.status, locale)}</small></> : t('بلا مندوب', 'No driver')}</span>{more('custody', t('العهدة', 'custody'))}</dd></div>
            <div><dt>{t('العداد', 'Odometer')}</dt><dd><span>{car.odo ? <>{car.odo.value.toLocaleString('en-US')} {t('كم', 'km')}<small>{fmtDay(car.odo.day, locale)}</small></> : t('لا قراءة', 'No reading')}</span></dd></div>
            <div><dt>{t('نهاية العقد', 'Contract ends')}</dt><dd><span>{contract ? fmtDay(contract.endDate, locale) : car.ownership === 'OWNED' ? lbl(OWNERSHIP, car.ownership, locale) : t('لا عقد ساري', 'No active contract')}</span>{contract && more('contract', t('العقد', 'contract'))}</dd></div>
            {open != null && <div><dt>{t('بلاغات مفتوحة', 'Open issues')}</dt><dd><span>{open ? <b>{N.format(open)}</b> : t('لا يوجد', 'None')}</span>{more('issues', t('البلاغات', 'issues'))}</dd></div>}
          </dl>
          {c && (
            <section className="q-cost" aria-label={t('ملخص التكلفة', 'Cost summary')}>
              <p className="q-per">{t('صافي التكلفة المعتمدة', 'Approved net cost')} · {periodLabel(from, to, locale)}</p>
              <b className="q-net"><Num>{fmtSar(c.net, locale, false)}</Num><small>{t('ر.س', 'SAR')}</small></b>
              <CostBar s={c} t={t} />
              <p className="q-eq">{c.perOrder != null ? <>{t('لكل طلب:', 'Per order:')} <b>{fmtSar(c.perOrder, locale)}</b> {t(`على ${N.format(c.orders.matched)} طلب`, `over ${c.orders.matched} orders`)}{c.orders.through && <>{' '}{t(`حتى ${fmtDay(c.orders.through, 'ar')}`, `to ${fmtDay(c.orders.through, 'en')}`)}</>}</> : <>{t('التكلفة لكل طلب غير متاحة:', 'Cost per order not available:')} {lbl(ORDERS_STATUS, c.orders.status, locale)}</>}</p>
              <Link className="link" href={file('expenses')}>{t('المصاريف', 'Expenses')}</Link>
            </section>
          )}
          <Link className="btn primary q-open" href={file()}>{t('فتح الملف الكامل', 'Open full profile')}</Link>
        </div>
      </Drawer>
    );
  }

  const TONE: Record<string, string> = { ok: 'available', hot: 'working', bad: 'stopped', warn: 'stopped', info: 'reserved' };
  const track = view === 'map' ? await fleetPositions(ctx.user.companyId, rows.filter((v) => !v.archived).map((v) => v.id), demoPosition) : null;
  const posBy = new Map(track?.points.map((p) => [p.vehicleId, p]));
  const points = rows.filter((v) => posBy.has(v.id)).map((v) => { const p = posBy.get(v.id)!; const s = displayStatus(v.opStatus, v.custody?.status ?? null); return { id: v.id, code: v.code, plate: v.plate, lat: p.lat, lng: p.lng, status: s[locale], tone: v.opStatus !== 'ACTIVE' ? 'stopped' : TONE[s.tone ?? 'info'], driver: v.custody?.driver.name ?? null, note: track!.source === 'DEMO' ? null : `${p.stale ? t('آخر موقع معروف', 'Last known location') : t('الموقع', 'Location')}: ${fmtTime(p.positionAt, locale)} · ${t('وصل المنصة', 'received')} ${fmtTime(p.receivedAt, locale)}`, stale: p.stale }; });
  const mapLabel = !track || track.source === 'DEMO' ? t('تتبّع تجريبي — ليس موقعًا حيًا', 'Demo tracking — not a live location') : track.disconnected ? t('انقطع التحديث — آخر مواقع معروفة', 'Updates interrupted — last known locations') : t('مواقع من مزوّد التتبّع', 'Locations from the tracking provider');
  const count = rows.length === vs.length ? carsWord(vs.length, locale) : t(`${N.format(rows.length)} من ${carsWord(vs.length, 'ar')}`, `${rows.length} of ${carsWord(vs.length, 'en')}`);

  return (
    <>
      <Head
        title={archived ? t('السيارات المؤرشفة', 'Archived vehicles') : t('الأسطول', 'Fleet')}
        actions={<>
          {canMap && (
            <div className="seg view-toggle" role="group" aria-label={t('طريقة العرض', 'View')}>
              <Link href={url({ view: null, car: null })} aria-current={view === 'list' ? 'true' : undefined}><List size={16} aria-hidden="true" />{t('قائمة', 'List')}</Link>
              <Link href={url({ view: 'map', car: null })} aria-current={view === 'map' ? 'true' : undefined}><MapIcon size={16} aria-hidden="true" />{t('خريطة', 'Map')}</Link>
            </div>
          )}
          {canCost && view === 'list' && <Period path="/vehicles" from={from} to={to} t={t} extra={Object.fromEntries(Object.entries(state).filter(([k]) => k !== 'from' && k !== 'to'))} />}
          {ctx.perms.has('vehicles.manage') && <Link className="btn primary small" href="/vehicles/new">{t('إضافة سيارة', 'Add vehicle')}</Link>}
        </>}
      />
      <section className="panel-x lst" aria-label={t('السيارات', 'Vehicles')}>
        <FleetBar path="/vehicles" vehicles={list} sp={sp} hasCost={canCost} hasPO={hasPO} locale={locale} t={t} keep={keep} sortable={view === 'list'}
          filters={<>
            <Link className="link" href={url({ archived: archived ? null : '1', car: null, status: null })}>{archived ? t('السيارات الحالية', 'Current vehicles') : t('المؤرشفة', 'Archived')}</Link>
            <label className="sort"><span>{t('الملكية', 'Ownership')}</span>
              <AutoSelect name="own" defaultValue={own}>
                <option value="">{t('الكل', 'All')}</option><option value="RENTED">{t('مستأجرة', 'Rented')}</option><option value="OWNED">{t('مملوكة', 'Owned')}</option>
              </AutoSelect>
            </label>
          </>} />
        <p className="f-info" aria-live="polite">{count}{canCost && !hasPO && view === 'list' && rows.length > 0 && t(`. التكلفة لكل طلب غير متاحة في ${periodLabel(from, to, 'ar')} لأي سيارة، والسبب داخل ملف كل سيارة.`, `. Cost per order is not available for ${periodLabel(from, to, 'en')}; the reason is in each vehicle profile.`)}</p>
        {view === 'list' ? (
          <VehicleRows rows={rows.slice(pg.skip, pg.skip + pg.take)} costs={costs} hasPO={hasPO} selected={car?.id} clearHref={`/vehicles?${new URLSearchParams(keep)}`} quick={(id) => url({ car: String(id) })} locale={locale} t={t} />
        ) : (
          <figure className="fmap">
            <figcaption><Info size={16} strokeWidth={1.75} className="ic" aria-hidden="true" /><span><b>{track?.source ? mapLabel : t('التتبّع غير مربوط', 'Tracking is not connected')}</b>. {track?.source === 'AWTL' ? t(`الموقع الأقدم من ${track.staleMinutes} دقيقة يظهر كآخر موقع معروف. الموقع لا يغيّر العهدة.`, `A location older than ${track.staleMinutes} minutes shows as last known. Location never changes custody.`) : t('يتاح التتبّع الفعلي عند توفر مزوّد خدمة يدعم الربط عبر API ومنح صلاحية الوصول.', 'Live tracking becomes available once a service provider supports API integration and grants access.')}</span></figcaption>
            {track?.source && <DemoMap points={points} carHref={`${url({ car: null })}${url({ car: null }).includes('?') ? '&' : '?'}car=`} t={{ label: mapLabel, fail: t('تعذّر تحميل الخريطة (قد يكون الاتصال بالإنترنت غير متاح). استخدم القائمة أسفلها أو عرض القائمة.', 'The map could not load (internet may be unavailable). Use the links below or the list view.'), driver: t('المندوب', 'Driver'), none: t('بلا مندوب', 'No driver'), loading: t('جارٍ تحميل الخريطة…', 'Loading map…') }} />}
            <ul className="pin-list" aria-label={t('السيارات على الخريطة', 'Vehicles on the map')}>
              {points.map((p) => <li key={p.id}><Link href={url({ car: String(p.id) })} scroll={false}><b>{p.code}</b> <span>{p.status}{p.note && <small className={p.stale ? 'warn-t' : ''}> · {p.note}</small>}</span></Link></li>)}
            </ul>
          </figure>
        )}
      </section>
      {view === 'list' && <Pager p={pg} path="/vehicles" sp={{ ...state }} t={t} />}
      {quick}
    </>
  );
}
