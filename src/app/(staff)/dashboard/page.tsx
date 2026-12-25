import { flat } from '@/lib/paging';
import Link from 'next/link';
import { staffCtx } from '@/lib/current';
import { getT, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { computeCosts, sumCosts } from '@/server/costs';
import { vehiclesWithCustody } from '@/server/views';
import { loadTasks } from '@/server/tasks';
import { Empty, Head, PanelHead } from '@/components/ui';
import { Period, periodLabel } from '@/components/Period';
import { CostBar, CostChart, Num, costParts, grossOf } from '@/components/CostChart';
import { PLink } from '@/components/PLink';
import { TaskList } from '@/components/TaskList';
import { STATES, carsWord, fleetState, stateLabel, type FleetState } from '@/components/fleet';

/**
 * الرئيسية: ملخص للإدارة في عمودين بمعنى واحد لكل عمود.
 * «الأسطول الآن» حالات لحظية وما ينتظر إجراء، و«التكلفة» كل ما يتبع الفترة المختارة.
 */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const canV = ctx.perms.has('vehicles.view');
  const canCost = ctx.perms.has('costs.view');
  const N = nf(locale);
  const period = new URLSearchParams({ from, to }).toString();
  const by = sp.by === 'vehicle' ? 'vehicle' : 'category';

  const vs = canV ? await vehiclesWithCustody(ctx) : [];
  // كل السيارات ومنها المؤرشفة: الإجمالي هنا هو إجمالي تقرير التكلفة نفسه، ولا ينقص بأرشفة سيارة
  const costs = canCost ? await computeCosts(cid, from, to) : null;
  const totals = costs ? sumCosts([...costs.values()]) : null;
  const tasks = await loadTasks(ctx, t, locale);
  const n = Object.fromEntries(STATES.map((s) => [s, vs.filter((v) => fleetState(v.opStatus, v.custody?.status) === s).length])) as Record<FleetState, number>;
  const returning = vs.filter((v) => v.opStatus === 'ACTIVE' && v.custody?.status === 'RETURN_REQUESTED').length;
  const inRepair = vs.filter((v) => v.opStatus === 'IN_REPAIR').length;
  const state = (s: FleetState, sub: string) => (
    <Link className={`kpi st-${s}`} href={`/vehicles?status=${s}`}>
      <span className="kpi-l"><i className="dot" aria-hidden="true" />{stateLabel(s, t)}</span><b className="kpi-v">{N.format(n[s])}</b><span className="kpi-s">{sub}</span>
    </Link>
  );
  const cars = costs && by === 'vehicle' ? await prisma.vehicle.findMany({ where: { companyId: cid, id: { in: [...costs.values()].filter((c) => grossOf(c) !== 0 || c.net !== 0).map((c) => c.vehicleId) } }, select: { id: true, code: true, archived: true } }) : [];
  const m = (v: number) => fmtSar(v, locale, false);

  return (
    <div className="s2 s2-home">
      <Head title={t('ملخص الأسطول', 'Fleet summary')} actions={canCost && <Period path="/dashboard" from={from} to={to} t={t} extra={by === 'vehicle' ? { by } : {}} />} />
      <div className={`home-grid ${totals ? '' : 'solo'}`}>
        <div className="col">
          {canV && (
            <section className="panel-x now" aria-labelledby="nw-t">
              <PanelHead id="nw-t" title={t('الأسطول الآن', 'Fleet now')}><Link className="link" href="/vehicles">{t(`كل السيارات (${N.format(vs.length)})`, `All vehicles (${vs.length})`)}</Link></PanelHead>
              <div className="kpis">
                {state('working', returning ? t(`منها ${N.format(returning)} طلب تسليم`, `${returning} return requested`) : t('مع مندوب', 'With drivers'))}
                {state('available', t('بلا مندوب', 'No driver'))}
                {state('stopped', inRepair ? t(`منها ${N.format(inRepair)} قيد الإصلاح`, `${inRepair} in repair`) : t('خارج التشغيل', 'Out of operation'))}
              </div>
              <p className="kfoot">{t('المجموع', 'Total')} {carsWord(vs.length, locale)}
                {n.reserved > 0 ? <>{t('، منها ', ', including ')}<Link className="link" href="/vehicles?status=reserved">{t(`${N.format(n.reserved)} بانتظار الاستلام`, `${n.reserved} awaiting pickup`)}</Link><span className="kfoot-why">{t('، مسندة لمندوب لم يستلمها بعد', ', assigned but not picked up yet')}</span></> : t('، كلها ضمن الحالات الثلاث', ', all in the three states')}.
              </p>
            </section>
          )}
          <section className="panel-x todo" aria-labelledby="td-t">
            <PanelHead id="td-t" title={t('يحتاج إجراء', 'Needs action')}>{tasks.length > 3 && <Link className="link" href="/tasks">{t(`عرض الكل (${N.format(tasks.length)})`, `View all (${tasks.length})`)}</Link>}</PanelHead>
            {tasks.length ? <TaskList tasks={tasks.slice(0, 3)} /> : <Empty title={t('لا شيء ينتظر الآن', 'Nothing waiting right now')} />}
          </section>
        </div>

        {totals && costs && (
          <section className="panel-x cost" aria-labelledby="co-t">
            <PanelHead id="co-t" title={t('التكلفة', 'Cost')} sub={periodLabel(from, to, locale)}>
              <div className="seg sm" role="group" aria-label={t('طريقة العرض', 'View')}>
                <PLink href={`/dashboard?${period}`} scroll={false} aria-current={by === 'category' ? 'true' : undefined}>{t('حسب البند', 'By category')}</PLink>
                <PLink href={`/dashboard?${period}&by=vehicle`} scroll={false} aria-current={by === 'vehicle' ? 'true' : undefined}>{t('حسب السيارة', 'By vehicle')}</PLink>
              </div>
            </PanelHead>
            <Link className="kpi k-money" href={`/expenses?${period}`}>
              <span className="kpi-l">{t('صافي التكلفة المعتمدة', 'Approved net cost')}</span>
              <b className="kpi-v"><Num>{m(totals.net)}</Num><small>{t('ر.س', 'SAR')}</small></b>
              <span className="kpi-s">{totals.pendingCount ? t(`لا يشمل ${N.format(totals.pendingCount)} مصروفًا معلّقًا بقيمة ${m(totals.pending)}`, `Excludes ${totals.pendingCount} pending expenses worth ${m(totals.pending)}`) : t('لا مصاريف معلّقة في الفترة', 'No pending expenses in the period')}</span>
            </Link>
            {by === 'category' ? <CostChart s={totals} net={totals.net} locale={locale} t={t} href={`/expenses?${period}`} /> : <ByVehicle />}
          </section>
        )}
      </div>
    </div>
  );

  function ByVehicle() {
    const rows = cars.map((v) => ({ v, c: costs!.get(v.id)! })).sort((a, b) => b.c.net - a.c.net);
    const top = rows.slice(0, 5), rest = rows.slice(5);
    const max = Math.max(1, ...top.map((x) => grossOf(x.c)));
    return (
      <div className="brk by-car">
        <ul className="cat-key">{costParts(totals!, t).map((p) => <li key={p.k}><i className={`sw c-${p.k}`} aria-hidden="true" />{p.l}</li>)}</ul>
        <ul className="brk-rows">
          {top.map(({ v, c }) => (
            <li key={v.id}><Link className="brk-row" href={`/vehicles/${v.id}?${period}&tab=expenses`}>
              <span className="brk-n">{t(`السيارة ${v.code}`, `Vehicle ${v.code}`)}{v.archived && <small>{t('مؤرشفة', 'archived')}</small>}{c.settlements !== 0 && <small>{t(`بعد خصم ${m(c.settlements)}`, `after ${m(c.settlements)} off`)}</small>}</span>
              <CostBar s={c} t={t} scale={grossOf(c) / max} /><b className="brk-v" dir="ltr">{m(c.net)}</b>
            </Link></li>
          ))}
          {rest.length > 0 && <li><Link className="brk-row rest" href={ctx.perms.has('reports.view') ? `/reports?${period}` : `/vehicles?${period}`}><span className="brk-n">{locale === 'ar' ? `${carsWord(rest.length, 'ar')} أخرى` : `${rest.length} others`}</span><span /><b className="brk-v" dir="ltr">{m(rest.reduce((a, x) => a + x.c.net, 0))}</b></Link></li>}
        </ul>
      </div>
    );
  }
}
