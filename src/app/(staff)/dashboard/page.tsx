import Link from 'next/link';
import { ClipboardCheck, ChevronRight, Clock, FileText, Gauge, KeyRound, TriangleAlert, Wrench } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT, nf, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { computeCosts, sumCosts } from '@/server/costs';
import { computeAlerts } from '@/server/alerts';
import { vehiclesWithCustody } from '@/server/views';
import { Head } from '@/components/ui';
import { Period } from '@/components/Period';
import { STATES, VehicleList, carsWord, fleetState, stateLabel, type FleetState } from '@/components/fleet';

/** نص الخادم قد يحوي تواريخ ISO: نعرضها مقروءة حتى لا تنكسر في اتجاه النص */
const prose = (s: string, locale: 'ar' | 'en') => s.replace(/\(?(\d{4}-\d{2}-\d{2})\)?/g, (_m, d: string) => fmtDay(d, locale));

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const canV = ctx.perms.has('vehicles.view');
  const canCost = ctx.perms.has('costs.view');
  const N = nf(locale);

  const vs = canV ? await vehiclesWithCustody(ctx) : [];
  const costs = canCost ? await computeCosts(cid, from, to, vs.map((v) => v.id)) : null;
  const totals = costs ? sumCosts([...costs.values()]) : null;
  const alerts = await computeAlerts(cid);
  const openIssues = await prisma.issue.count({ where: { companyId: cid, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
  const pendingExp = await prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } });
  const pendingEst = await prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } });
  const pendingSet = await prisma.settlement.count({ where: { companyId: cid, status: 'PENDING' } });
  const returns = ctx.perms.has('custody.manage') ? await prisma.custody.count({ where: { status: 'RETURN_REQUESTED', vehicle: { companyId: cid } } }) : 0;

  const by = Object.fromEntries(STATES.map((s) => [s, vs.filter((v) => fleetState(v.opStatus, v.custody?.status) === s)])) as Record<FleetState, typeof vs>;

  // يحتاج إجراء: مرتب بالأهمية (الاعتماد، الأعطال، طلبات التسليم، ثم تنبيهات العقود والعداد)
  type Act = { sev: 'high' | 'mid'; text: string; href: string; icon: typeof Wrench };
  const acts: Act[] = [];
  const pendingAll = pendingExp + pendingEst + pendingSet;
  if (pendingAll) acts.push({ sev: 'high', icon: ClipboardCheck, href: ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING', text: t(`${N.format(pendingAll)} بانتظار الاعتماد`, `${pendingAll} awaiting approval`) });
  if (returns) acts.push({ sev: 'high', icon: KeyRound, href: '/custody', text: t(`${N.format(returns)} طلب تسليم سيارة بانتظار الاعتماد`, `${returns} vehicle return request(s) waiting`) });
  if (openIssues && (ctx.perms.has('issues.view') || ctx.perms.has('issues.manage'))) acts.push({ sev: 'mid', icon: Wrench, href: '/issues', text: t(`${N.format(openIssues)} بلاغ مفتوح قيد المتابعة`, `${openIssues} open issue(s) in progress`) });
  for (const a of [...alerts].sort((x, y) => (x.severity === 'high' ? 0 : 1) - (y.severity === 'high' ? 0 : 1))) {
    acts.push({ sev: a.severity === 'high' ? 'high' : 'mid', href: a.link, text: prose(locale === 'ar' ? a.ar : a.en, locale), icon: /CONTRACT/.test(a.kind) ? FileText : /ODOMETER/.test(a.kind) ? Gauge : TriangleAlert });
  }

  const parts = totals ? [
    { k: 'rent', l: t('الإيجار', 'Rent'), v: totals.rent }, { k: 'fuel', l: t('الوقود', 'Fuel'), v: totals.fuel },
    { k: 'repair', l: t('الإصلاح', 'Repair'), v: totals.repair }, { k: 'other', l: t('أخرى', 'Other'), v: totals.other },
  ] : [];
  const gross = parts.reduce((a, p) => a + p.v, 0);

  return (
    <>
      <Head title={t('لوحة الأسطول', 'Fleet overview')} sub={`${fmtDay(from, locale)} – ${fmtDay(to, locale)}`} actions={<Period path="/dashboard" from={from} to={to} t={t} />} />
      <div className={`overview${totals ? '' : ' no-money'}`}>
        <section className="panel" aria-labelledby="f-title">
          <div className="panel-head"><h2 id="f-title">{t('الأسطول الآن', 'Fleet right now')}</h2></div>
          <div className="fleet-figure"><b className="big">{N.format(by.working.length)}</b><span className="of">{t(`من ${carsWord(vs.length, 'ar')} تعمل الآن`, `of ${carsWord(vs.length, 'en')} working now`)}</span></div>
          {vs.length > 0 && (
            <div className="distr" role="img" aria-label={STATES.map((s) => `${stateLabel(s, t)} ${by[s].length}`).join('، ')}>
              {STATES.filter((s) => by[s].length).map((s) => <span key={s} className={`seg-${s}`} style={{ flex: by[s].length }} />)}
            </div>
          )}
          <ul className="legend">{STATES.map((s) => <li key={s} className={`st-${s}`}><i className="dot" />{stateLabel(s, t)} <b>{N.format(by[s].length)}</b></li>)}</ul>
          {vs.length > 0 && (
            <div className="ptiles" aria-label={t('كل السيارات حسب الحالة', 'All cars by status')}>
              {vs.map((v) => { const s = fleetState(v.opStatus, v.custody?.status); return <Link key={v.id} href={`/vehicles/${v.id}?${new URLSearchParams({ from, to })}`} className={`ptile st-${s}`} title={`${v.code} · ${stateLabel(s, t)}`}><b>{v.code}</b><i className="dot" /></Link>; })}
            </div>
          )}
        </section>

        {totals && (
          <section className="panel" aria-labelledby="m-title">
            <div className="panel-head"><h2 id="m-title">{t('صافي التكلفة المعتمدة', 'Approved net cost')}</h2><Link className="link-more" href={`/reports?${new URLSearchParams({ from, to })}`}>{t('التقرير', 'Report')}</Link></div>
            <div className="money-figure"><b className="big">{fmtSar(totals.net, locale, false)}</b><span>{t('ر.س', 'SAR')}</span></div>
            <p className="money-note">{t('شامل الضريبة، بعد التسويات', 'VAT included, after settlements')}</p>
            {gross > 0 && <div className="stackbar" role="img" aria-label={parts.map((p) => `${p.l} ${fmtSar(p.v, locale, false)}`).join('، ')}>{parts.filter((p) => p.v > 0).map((p) => <span key={p.k} className={`c-${p.k}`} style={{ flex: p.v }} />)}</div>}
            <ul className="breakdown">
              {parts.map((p) => <li key={p.k} className={`c-${p.k}`}><i /><span>{p.l}</span><b>{fmtSar(p.v, locale, false)}</b></li>)}
              {totals.settlements > 0 && <li className="settle"><i /><span>{t('تسويات مخصومة', 'Settlements deducted')}</span><b>−{fmtSar(totals.settlements, locale, false)}</b></li>}
            </ul>
            {totals.pendingCount > 0 && (
              <Link className="pending-line" href={ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING'}>
                <Clock size={16} aria-hidden="true" /><span>{t(`${N.format(totals.pendingCount)} معلّق غير محسوب: `, `${totals.pendingCount} pending, not counted: `)}<b>{fmtSar(totals.pending, locale)}</b></span>
              </Link>
            )}
          </section>
        )}

        <section className="panel todo" aria-labelledby="a-title">
          <div className="panel-head"><h2 id="a-title">{t('يحتاج إجراء', 'Needs action')}</h2><span className="count-pill">{N.format(acts.length)}</span></div>
          {acts.length ? (
            <ol className="todo-list">
              {acts.slice(0, 7).map((a, i) => { const I = a.icon; return <li key={i} className={a.sev}><Link href={a.href}><I size={17} aria-hidden="true" /><span>{a.text}</span><ChevronRight size={15} className="chev flip" aria-hidden="true" /></Link></li>; })}
            </ol>
          ) : <p className="muted small">{t('لا شيء ينتظر الآن.', 'Nothing waiting right now.')}</p>}
          {acts.length > 7 && <Link className="link-more" href="/notifications">{t(`و${acts.length - 7} أخرى`, `and ${acts.length - 7} more`)}</Link>}
        </section>
      </div>

      {canV && <VehicleList path="/dashboard" vehicles={vs} costs={costs} sp={sp} locale={locale} t={t} keep={{ from, to }} title={t('السيارات', 'Vehicles')} />}
    </>
  );
}
