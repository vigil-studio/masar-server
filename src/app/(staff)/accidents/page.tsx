import { cut } from '@/lib/text';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Search } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { isDay } from '@/lib/time';
import { one, paging, withParams, type SP, flat } from '@/lib/paging';
import { ACCIDENT_STATUS, lbl } from '@/lib/labels';
import { countAccidents, listAccidents, type AccidentFilter } from '@/server/accidents';
import { Badge, Empty, Head } from '@/components/ui';
import { AutoSelect } from '@/components/AutoSelect';
import { Pager } from '@/components/Pager';

export default async function Accidents({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('accidents.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const status = one(sp, 'status') || 'OPEN', q = one(sp, 'q'), sort = one(sp, 'sort') === 'old' ? 'old' as const : 'new' as const;
  const vehicleId = Number(one(sp, 'vehicle')) || undefined;
  const from = isDay(one(sp, 'from')) ? one(sp, 'from') : undefined, to = isDay(one(sp, 'to')) ? one(sp, 'to') : undefined;
  const base: AccidentFilter = { q, vehicleId, from, to };
  const keys = ['OPEN', ...Object.keys(ACCIDENT_STATUS), 'ALL'];
  const cur = keys.includes(status) ? status : 'OPEN';
  const counts = await Promise.all(keys.map((k) => countAccidents(ctx, { ...base, status: k === 'ALL' ? undefined : k })));
  const pg = paging(sp, counts[keys.indexOf(cur)], 25);
  const list = await listAccidents(ctx, { ...base, status: cur === 'ALL' ? undefined : cur }, pg, sort);
  const vehicle = vehicleId ? await prisma.vehicle.findFirst({ where: { id: vehicleId, companyId: ctx.user.companyId }, select: { code: true } }) : null;
  const label = (k: string) => (k === 'OPEN' ? t('المفتوحة', 'Open') : k === 'ALL' ? t('الكل', 'All') : lbl(ACCIDENT_STATUS, k, locale));
  const filtered = !!(q || from || to || vehicleId);
  return (
    <>
      <Head title={t('الحوادث', 'Accidents')} sub={t('سجل مستقل عن بلاغات الصيانة. تسجيل الحادث لا يضيف تكلفة.', 'A record separate from maintenance issues. Logging an accident adds no cost.')} actions={<>
        {ctx.perms.has('reports.view') && <Link className="btn small" href="/reports?type=accidents">{t('تقرير الحوادث', 'Accidents report')}</Link>}
        {ctx.perms.has('accidents.manage') && <Link className="btn primary small" href={`/accidents/new${vehicleId ? `?vehicle=${vehicleId}` : ''}`}>{t('تسجيل حادث', 'Log accident')}</Link>}
      </>} />
      <section className="panel-x lst" aria-label={t('الحوادث', 'Accidents')}>
        <nav className="filters" aria-label={t('تصفية حسب الحالة', 'Filter by status')}>
          {keys.map((k, i) => <Link key={k} className="flt" href={withParams('/accidents', sp, { status: k, page: null })} aria-current={cur === k ? 'true' : undefined} scroll={false}>{label(k)} <b>{counts[i]}</b></Link>)}
        </nav>
        <form className="f-tools" method="get" role="search">
          <input type="hidden" name="status" value={cur} />{vehicleId && <input type="hidden" name="vehicle" value={vehicleId} />}
          <label className="f-search"><Search size={17} strokeWidth={1.75} className="ic" aria-hidden="true" /><input type="search" name="q" defaultValue={q} placeholder={t('رقم الحادث، السيارة، المندوب، المكان أو المرجع', 'Accident no., vehicle, driver, place or reference')} aria-label={t('بحث في الحوادث', 'Search accidents')} /></label>
          <div className="f-end">
            <label className="sort"><span>{t('من', 'From')}</span><input type="date" name="from" defaultValue={from ?? ''} /></label>
            <label className="sort"><span>{t('إلى', 'To')}</span><input type="date" name="to" defaultValue={to ?? ''} /></label>
            <label className="sort"><span>{t('الترتيب', 'Sort by')}</span><AutoSelect name="sort" defaultValue={sort}><option value="new">{t('الأحدث', 'Newest')}</option><option value="old">{t('الأقدم', 'Oldest')}</option></AutoSelect></label>
            <button className="btn small">{t('تطبيق', 'Apply')}</button>
            {filtered && <Link className="link" href={`/accidents?status=${cur}`}>{t('مسح', 'Clear')}</Link>}
          </div>
        </form>
        {vehicle && <p className="f-info">{t(`حوادث السيارة ${vehicle.code} فقط.`, `Vehicle ${vehicle.code} only.`)}</p>}
        {list.length === 0 ? <Empty title={filtered ? t('لا حوادث تطابق البحث', 'No accidents match') : cur === 'OPEN' ? t('لا حوادث مفتوحة', 'No open accidents') : t('لا توجد حوادث', 'No accidents')} /> : (
          <ul className="issue-list with-car">{list.map((a) => (
            <li key={a.id}>
              <Link className="iss-car" href={`/accidents/${a.id}`}>{t(`السيارة ${a.vehicle.code}`, `Vehicle ${a.vehicle.code}`)}</Link>
              <div className="iss-main"><b><bdi>{a.place}</bdi>{a.unusable && a.status !== 'CLOSED' && <> <span className="flag">{t('لا تصلح للاستخدام', 'Unusable')}</span></>}</b><p>{cut(a.description, 140)}</p>
                <small className="muted">{a.driver?.name ?? t('لا عهدة موثقة وقت الحادث', 'No documented custody at the time')} · {t('المتابعة:', 'Follow-up:')} {a.assignee?.name ?? t('غير مسند', 'unassigned')}{a._count.issues > 0 && ` · ${t('له بلاغ إصلاح', 'has a repair issue')}`}</small></div>
              <span className="iss-meta"><Badge tone={ACCIDENT_STATUS[a.status].tone}>{lbl(ACCIDENT_STATUS, a.status, locale)}</Badge><bdi>#{a.number}</bdi><small>{fmtTime(a.occurredAt, locale)}</small></span>
            </li>))}</ul>
        )}
      </section>
      <Pager p={pg} path="/accidents" sp={sp} t={t} />
    </>
  );
}
