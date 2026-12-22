import Link from 'next/link';
import { ChevronRight, Search } from 'lucide-react';
import { fmtSar } from '@/lib/money';
import { fmtDay, nf, type Locale } from '@/lib/i18n';
import { CUSTODY_STATUS, OP_STATUS, lbl, ORDERS_STATUS } from '@/lib/labels';
import type { VehicleCost } from '@/server/costs';
import { AutoSelect } from './AutoSelect';

type TT = (a: string, e: string) => string;
export type FleetState = 'working' | 'available' | 'reserved' | 'stopped';
export const STATES: FleetState[] = ['working', 'available', 'reserved', 'stopped'];

/** نفس منطق fleetCounts في الخادم: الحالة التشغيلية أولًا ثم العهدة */
export function fleetState(op: string, custody?: string | null): FleetState {
  if (op !== 'ACTIVE') return 'stopped';
  if (custody === 'ACTIVE' || custody === 'RETURN_REQUESTED') return 'working';
  if (custody === 'PENDING_PICKUP') return 'reserved';
  return 'available';
}
export const stateLabel = (s: FleetState, t: TT) =>
  ({ working: t('عاملة', 'Working'), available: t('متاحة', 'Available'), reserved: t('بانتظار الاستلام', 'Awaiting pickup'), stopped: t('متوقفة', 'Stopped') })[s];

export function carsWord(n: number, locale: Locale) {
  const N = nf(locale);
  if (locale === 'en') return `${N.format(n)} ${n === 1 ? 'vehicle' : 'vehicles'}`;
  if (n === 1) return 'سيارة واحدة';
  if (n === 2) return 'سيارتان';
  return `${N.format(n)} ${n >= 3 && n <= 10 ? 'سيارات' : 'سيارة'}`;
}

export type ListVehicle = {
  id: number; code: string; plate: string; make: string; model: string; opStatus: string; archived?: boolean;
  custody: { status: string; driver: { name: string; driverCode: string | null } } | null;
  odo: { value: number; day: string } | null;
};

/** شريط الأسطول: تبويبات الحالة، ثم البحث والترتيب. كلها GET في الخادم (تعمل بلا JavaScript). */
export function FleetBar({ path, vehicles, sp, hasCost, hasPO, locale, t, keep = {}, filters, sortable }: {
  path: string; vehicles: ListVehicle[]; sp: Record<string, string>; hasCost: boolean; hasPO: boolean; locale: Locale; t: TT; keep?: Record<string, string>; filters?: React.ReactNode; sortable: boolean;
}) {
  const N = nf(locale);
  const { q, status, sort } = readFleetQuery(sp, hasCost, hasPO);
  const n = (s: FleetState) => vehicles.filter((v) => fleetState(v.opStatus, v.custody?.status) === s).length;
  const href = (s: string) => `${path}?${new URLSearchParams({ ...keep, ...(q ? { q } : {}), ...(sort !== 'code' ? { sort } : {}), status: s })}`;
  return (
    <>
      <nav className="filters" aria-label={t('تصفية حسب الحالة', 'Filter by status')}>
        <Link className="flt" href={href('all')} aria-current={status === 'all' ? 'true' : undefined} scroll={false}>{t('الكل', 'All')} <b>{N.format(vehicles.length)}</b></Link>
        {STATES.map((s) => (
          <Link key={s} className={`flt st-${s}`} href={href(s)} aria-current={status === s ? 'true' : undefined} scroll={false}>
            <i className="dot" aria-hidden="true" />{stateLabel(s, t)} <b>{N.format(n(s))}</b>
          </Link>
        ))}
      </nav>
      <form className="f-tools" method="get" action={path} role="search">
        {Object.entries(keep).filter(([k]) => k !== 'own').map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        {status !== 'all' && <input type="hidden" name="status" value={status} />}
        <label className="f-search"><Search size={17} strokeWidth={1.75} className="ic" aria-hidden="true" /><input type="search" name="q" defaultValue={q} placeholder={t('رقم، لوحة، موديل أو مندوب', 'Number, plate, model or driver')} aria-label={t('بحث في السيارات', 'Search vehicles')} /></label>
        <div className="f-end">
          {filters}
          {sortable && (
            <label className="sort"><span>{t('الترتيب', 'Sort by')}</span>
              <AutoSelect name="sort" defaultValue={sort}>
                <option value="code">{t('رقم السيارة', 'Car number')}</option>
                <option value="state">{t('الحالة', 'Status')}</option>
                {hasCost && <option value="cost">{t('الأعلى تكلفة', 'Highest cost')}</option>}
                {hasPO && <option value="perOrder">{t('الأعلى لكل طلب', 'Highest per order')}</option>}
              </AutoSelect>
            </label>
          )}
          <noscript><button className="btn small" type="submit">{t('تطبيق', 'Apply')}</button></noscript>
        </div>
      </form>
    </>
  );
}

export function readFleetQuery(sp: Record<string, string>, hasCost: boolean, hasPO: boolean) {
  const q = (sp.q ?? '').trim();
  const status = (STATES as string[]).includes(sp.status) ? (sp.status as FleetState) : 'all';
  const ok = ['code', 'state', ...(hasCost ? ['cost'] : []), ...(hasPO ? ['perOrder'] : [])];
  return { q, status, sort: ok.includes(sp.sort) ? sp.sort : 'code' } as const;
}

/** نفس البحث والفلتر والترتيب للقائمة والخريطة */
export function filterFleet<T extends ListVehicle>(vehicles: T[], costs: Map<number, VehicleCost> | null, f: ReturnType<typeof readFleetQuery>): T[] {
  const needle = f.q.toLowerCase();
  const rank: Record<FleetState, number> = { stopped: 0, reserved: 1, working: 2, available: 3 };
  const st = (v: T) => fleetState(v.opStatus, v.custody?.status);
  return vehicles
    .filter((v) => (f.status === 'all' || st(v) === f.status) &&
      (!needle || `${v.code} ${v.plate} ${v.make} ${v.model} ${v.custody?.driver.name ?? ''} ${v.custody?.driver.driverCode ?? ''}`.toLowerCase().includes(needle)))
    .sort((a, b) => {
      const ca = costs?.get(a.id), cb = costs?.get(b.id);
      if (f.sort === 'cost') return (cb?.net ?? 0) - (ca?.net ?? 0);
      if (f.sort === 'perOrder') return (cb?.perOrder ?? -1) - (ca?.perOrder ?? -1);
      if (f.sort === 'state') return rank[st(a)] - rank[st(b)] || Number(a.code) - Number(b.code);
      return Number(a.code) - Number(b.code) || a.code.localeCompare(b.code);
    });
}

/** صفوف الأسطول. الضغط على الصف يفتح الملخص الجانبي، ومنه الملف الكامل. */
export function VehicleRows({ rows, costs, hasPO, selected, clearHref, quick, locale, t }: {
  rows: ListVehicle[]; costs: Map<number, VehicleCost> | null; hasPO: boolean; selected?: number; clearHref: string; quick: (id: number) => string; locale: Locale; t: TT;
}) {
  const N = nf(locale); const cur = t('ر.س', 'SAR');
  if (!rows.length) return <div className="empty"><b>{t('لا سيارات تطابق البحث أو الفلتر', 'No vehicles match this search or filter')}</b><Link className="btn small" href={clearHref}>{t('مسح البحث والفلتر', 'Clear search and filter')}</Link></div>;
  return (
    <div className={`vlist ${costs ? (hasPO ? 'c-po' : 'c-net') : 'c-none'}`} role="list">
      <div className="vrow vhead" aria-hidden="true">
        <span>{t('السيارة', 'Vehicle')}</span><span>{t('الحالة', 'Status')}</span><span>{t('المندوب والعهدة', 'Driver and custody')}</span><span className="v-odo">{t('العداد وآخر تحديث', 'Odometer, last update')}</span>
        {costs && <span className="r">{t('صافي الفترة', 'Period net')} ({cur})</span>}{costs && hasPO && <span className="r">{t('لكل طلب', 'Per order')} ({cur})</span>}<span />
      </div>
      {rows.map((v) => {
        const st = fleetState(v.opStatus, v.custody?.status); const c = costs?.get(v.id);
        return (
          <div key={v.id} className={`vrow st-${st}${selected === v.id ? ' sel' : ''}`} role="listitem">
            <Link className="v-id" href={quick(v.id)} scroll={false} aria-label={t(`ملخص السيارة ${v.code}`, `Vehicle ${v.code} summary`)}>
              <span className="v-num">{v.code}</span><span className="v-meta"><b>{v.make} {v.model}</b><small>{v.plate}</small></span>
            </Link>
            <span className="v-state"><i className="dot" aria-hidden="true" /><span>{stateLabel(st, t)}{v.opStatus !== 'ACTIVE' && v.opStatus !== 'STOPPED' && <small>{lbl(OP_STATUS, v.opStatus, locale)}</small>}{v.archived && <small>{t('مؤرشفة', 'Archived')}</small>}</span></span>
            <span className="v-driver">{v.custody ? <><b>{v.custody.driver.name}</b> <small>{lbl(CUSTODY_STATUS, v.custody.status, locale)}</small></> : <span className="muted">{t('بلا مندوب', 'No driver')}</span>}</span>
            <span className="v-odo">{v.odo ? <><b>{v.odo.value.toLocaleString('en-US')} {t('كم', 'km')}</b> <small>{fmtDay(v.odo.day, locale)}</small></> : <span className="muted">{t('لا قراءة', 'No reading')}</span>}</span>
            {costs && <span className="v-cost r" dir="ltr"><b>{c ? fmtSar(c.net, locale, false) : '—'}</b><small className="m-cur">{cur}</small></span>}
            {costs && hasPO && <span className="v-po r">{c && c.perOrder != null ? <><small className="m-cur">{t('لكل طلب', 'Per order')}</small><b dir="ltr">{fmtSar(c.perOrder, locale, false)}</b><small>{t(`${N.format(c.orders.matched)} طلب`, `${c.orders.matched} orders`)}</small></> : <small>{c ? lbl(ORDERS_STATUS, c.orders.status, locale) : '—'}</small>}</span>}
            <span className="v-go" aria-hidden="true"><ChevronRight size={16} className="flip" /></span>
          </div>
        );
      })}
    </div>
  );
}
