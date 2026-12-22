import Link from 'next/link';
import { ArrowUpDown, ChevronRight, Search } from 'lucide-react';
import { fmtSar } from '@/lib/money';
import { nf, type Locale } from '@/lib/i18n';
import { displayStatus, lbl, ORDERS_STATUS } from '@/lib/labels';
import type { VehicleCost } from '@/server/costs';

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
  ({ working: t('تعمل', 'Working'), available: t('متاحة', 'Available'), reserved: t('بانتظار الاستلام', 'Awaiting pickup'), stopped: t('متوقفة', 'Stopped') })[s];

export function carsWord(n: number, locale: Locale) {
  const N = nf(locale);
  if (locale === 'en') return `${N.format(n)} ${n === 1 ? 'vehicle' : 'vehicles'}`;
  if (n === 1) return 'سيارة واحدة';
  if (n === 2) return 'سيارتان';
  return `${N.format(n)} ${n >= 3 && n <= 10 ? 'سيارات' : 'سيارة'}`;
}

export type ListVehicle = {
  id: number; code: string; plate: string; make: string; model: string; opStatus: string;
  custody: { status: string; driver: { name: string; driverCode: string | null } } | null;
  extra?: React.ReactNode;
};

/**
 * قائمة السيارات: بحث، فلتر حالة، فرز — كلها GET في الخادم (تعمل بلا JavaScript).
 * الضغط على السيارة يفتح ملخصًا سريعًا (quick)، ورابط «الملف» يفتح صفحتها الكاملة.
 */
export function VehicleList({ path, vehicles, costs, sp, locale, t, keep = {}, title, extraHead, quick, filters }: {
  path: string; vehicles: ListVehicle[]; costs: Map<number, VehicleCost> | null; sp: Record<string, string>; locale: Locale; t: TT;
  keep?: Record<string, string>; title: string; extraHead?: string; quick?: (id: number) => string; filters?: React.ReactNode;
}) {
  const N = nf(locale);
  const q = (sp.q ?? '').trim();
  const status = (STATES as string[]).includes(sp.status) ? (sp.status as FleetState) : 'all';
  const sort = ['code', 'state', 'cost', 'perOrder'].includes(sp.sort) && (costs || !['cost', 'perOrder'].includes(sp.sort)) ? sp.sort : 'code';
  const counts = Object.fromEntries(STATES.map((s) => [s, vehicles.filter((v) => fleetState(v.opStatus, v.custody?.status) === s).length])) as Record<FleetState, number>;
  const needle = q.toLowerCase();
  const rank: Record<FleetState, number> = { stopped: 0, reserved: 1, working: 2, available: 3 };
  const rows = vehicles
    .filter((v) => (status === 'all' || fleetState(v.opStatus, v.custody?.status) === status) &&
      (!needle || `${v.code} ${v.plate} ${v.make} ${v.model} ${v.custody?.driver.name ?? ''} ${v.custody?.driver.driverCode ?? ''}`.toLowerCase().includes(needle)))
    .sort((a, b) => {
      const ca = costs?.get(a.id), cb = costs?.get(b.id);
      if (sort === 'cost') return (cb?.net ?? 0) - (ca?.net ?? 0);
      if (sort === 'perOrder') return (cb?.perOrder ?? -1) - (ca?.perOrder ?? -1);
      if (sort === 'state') return rank[fleetState(a.opStatus, a.custody?.status)] - rank[fleetState(b.opStatus, b.custody?.status)] || Number(a.code) - Number(b.code);
      return Number(a.code) - Number(b.code) || a.code.localeCompare(b.code);
    });
  const href = (o: Record<string, string>) => `${path}?${new URLSearchParams({ ...keep, ...(q ? { q } : {}), status, sort, ...o })}`;
  const hasCost = !!costs;
  const qs = keep.from ? `?${new URLSearchParams({ from: keep.from, to: keep.to })}` : '';
  return (
    <section className="fleet" aria-labelledby="vl-title">
      <h2 id="vl-title" className="sr-only">{title}</h2>
      <form className="f-tools" method="get" action={path} role="search">
        {Object.entries(keep).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
        <input type="hidden" name="status" value={status} />
        <label className="f-search"><Search size={17} aria-hidden="true" /><input type="search" name="q" defaultValue={q} placeholder={t('رقم، لوحة، موديل أو مندوب', 'Number, plate, model or driver')} aria-label={t('بحث في السيارات', 'Search vehicles')} /></label>
        <nav className="filters" aria-label={t('تصفية حسب الحالة', 'Filter by status')}>
          <Link className="flt" href={href({ status: 'all' })} aria-current={status === 'all' ? 'true' : undefined} scroll={false}>{t('الكل', 'All')} <b>{N.format(vehicles.length)}</b></Link>
          {STATES.map((s) => (
            <Link key={s} className={`flt st-${s}`} href={href({ status: s })} aria-current={status === s ? 'true' : undefined} scroll={false}>
              <i className="dot" aria-hidden="true" />{stateLabel(s, t)} <b>{N.format(counts[s])}</b>
            </Link>
          ))}
        </nav>
        <div className="f-end">
          {filters}
          <label className="sort"><ArrowUpDown size={15} aria-hidden="true" />
            <select name="sort" defaultValue={sort} aria-label={t('ترتيب', 'Sort')}>
              <option value="code">{t('رقم السيارة', 'Car number')}</option>
              <option value="state">{t('الحالة', 'Status')}</option>
              {hasCost && <option value="cost">{t('الأعلى تكلفة', 'Highest cost')}</option>}
              {hasCost && <option value="perOrder">{t('الأعلى لكل طلب', 'Highest per order')}</option>}
            </select>
          </label>
          <button className="btn small" type="submit">{t('تطبيق', 'Apply')}</button>
        </div>
      </form>
      <p className="f-info" aria-live="polite">{rows.length === vehicles.length ? carsWord(vehicles.length, locale) : t(`${N.format(rows.length)} من ${carsWord(vehicles.length, 'ar')}`, `${rows.length} of ${carsWord(vehicles.length, 'en')}`)}</p>
      <div className={`vlist${hasCost ? '' : ' no-cost'}`} role="list">
        <div className="vrow vhead" aria-hidden="true">
          <span>{t('السيارة', 'Vehicle')}</span><span>{t('الحالة', 'Status')}</span><span>{t('المندوب', 'Driver')}</span>
          {hasCost ? <><span className="num">{t('تكلفة الفترة', 'Period cost')}</span><span className="num">{t('لكل طلب', 'Per order')}</span></> : <span>{extraHead ?? ''}</span>}
          <span />
        </div>
        {rows.length === 0 ? (
          <div className="empty"><b>{t('لا سيارات تطابق البحث أو الفلتر', 'No vehicles match this search or filter')}</b><Link className="btn small mt-s" href={`${path}?${new URLSearchParams(keep)}`}>{t('مسح الفلاتر', 'Clear filters')}</Link></div>
        ) : rows.map((v) => {
          const st = fleetState(v.opStatus, v.custody?.status);
          const ds = displayStatus(v.opStatus, v.custody?.status);
          const c = costs?.get(v.id);
          const full = `/vehicles/${v.id}${qs}`;
          return (
            <div key={v.id} className={`vrow st-${st}`} role="listitem">
              <Link className="v-id" href={quick ? quick(v.id) : full} scroll={!quick} aria-label={quick ? t(`ملخص السيارة ${v.code}`, `Vehicle ${v.code} summary`) : t(`فتح السيارة ${v.code}`, `Open vehicle ${v.code}`)}>
                <span className="v-num">{v.code}</span>
                <span className="v-meta"><b>{v.plate}</b><small>{v.make} {v.model}</small></span>
              </Link>
              <span className="v-state"><i className="dot" aria-hidden="true" />{ds[locale]}</span>
              <span className="v-driver">{v.custody ? <><b>{v.custody.driver.name}</b><small className="ltr">{v.custody.driver.driverCode}</small></> : <span className="none">{t('بلا مندوب', 'Unassigned')}</span>}</span>
              {hasCost ? (
                <>
                  <span className="v-cost num">{c ? <><b>{fmtSar(c.net, locale, false)}</b> <small>{t('ر.س', 'SAR')}</small></> : '—'}</span>
                  <span className="v-po num">{c && c.perOrder != null ? <><b>{fmtSar(c.perOrder, locale, false)}</b><small>{t(`${N.format(c.orders.matched)} طلب`, `${c.orders.matched} orders`)}</small></> : <small className="reason">{c ? lbl(ORDERS_STATUS, c.orders.status, locale) : '—'}</small>}</span>
                </>
              ) : <span className="v-cell">{v.extra ?? null}</span>}
              <Link className="v-open" href={full} aria-label={t(`الملف الكامل للسيارة ${v.code}`, `Vehicle ${v.code} full file`)}>{t('الملف', 'File')}<ChevronRight size={16} className="flip" aria-hidden="true" /></Link>
            </div>
          );
        })}
      </div>
    </section>
  );
}
