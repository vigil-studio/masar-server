import Link from 'next/link';
import { ArrowRight } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT, nf, fmtDay } from '@/lib/i18n';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { computeCosts, sumCosts } from '@/server/costs';
import { vehiclesWithCustody } from '@/server/views';
import { loadTasks } from '@/server/tasks';
import { Period } from '@/components/Period';
import { CostChart } from '@/components/CostChart';
import { TaskList } from '@/components/TaskList';
import { STATES, carsWord, fleetState, type FleetState } from '@/components/fleet';

/** الرئيسية: أربعة مؤشرات، رسم واحد للتكلفة، وأهم ثلاث مهام. التفاصيل في صفحاتها. */
export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const canV = ctx.perms.has('vehicles.view');
  const canCost = ctx.perms.has('costs.view');
  const N = nf(locale);
  const period = new URLSearchParams({ from, to }).toString();

  const vs = canV ? await vehiclesWithCustody(ctx) : [];
  const totals = canCost ? sumCosts([...(await computeCosts(cid, from, to, vs.map((v) => v.id))).values()]) : null;
  const tasks = await loadTasks(ctx, t, locale);
  const by = Object.fromEntries(STATES.map((s) => [s, vs.filter((v) => fleetState(v.opStatus, v.custody?.status) === s).length])) as Record<FleetState, number>;
  const go = <span className="kpi-go">{t('عرض', 'View')}<ArrowRight size={15} className="flip" aria-hidden="true" /></span>;

  return (
    <>
      <div className="head home-head">
        <div><h1>{t('الأسطول اليوم', 'Fleet today')}</h1><p className="phead-sub">{fmtDay(from, locale)} – {fmtDay(to, locale)}</p></div>
        <div className="actions"><Period path="/dashboard" from={from} to={to} t={t} /></div>
      </div>

      {canV && (
        <nav className="hkpis" aria-label={t('المؤشرات', 'Indicators')}>
          <Link className="hkpi st-working" href="/vehicles?status=working">
            <span className="kpi-l"><i className="dot" aria-hidden="true" />{t('عاملة', 'Working')}</span>
            <b className="kpi-v">{N.format(by.working)}</b>
            <small>{t(`من ${carsWord(vs.length, 'ar')}`, `of ${carsWord(vs.length, 'en')}`)}</small>{go}
          </Link>
          <Link className="hkpi st-available" href="/vehicles?status=available">
            <span className="kpi-l"><i className="dot" aria-hidden="true" />{t('متاحة', 'Available')}</span>
            <b className="kpi-v">{N.format(by.available)}</b>
            <small>{by.reserved ? t(`و${N.format(by.reserved)} بانتظار الاستلام`, `+${by.reserved} awaiting pickup`) : t('بلا مندوب', 'No driver')}</small>{go}
          </Link>
          <Link className="hkpi st-stopped" href="/vehicles?status=stopped">
            <span className="kpi-l"><i className="dot" aria-hidden="true" />{t('متوقفة', 'Stopped')}</span>
            <b className="kpi-v">{N.format(by.stopped)}</b>
            <small>{t('صيانة أو خارج الخدمة', 'Maintenance or out of service')}</small>{go}
          </Link>
          {totals && (
            <Link className="hkpi money" href={`/expenses?${period}`}>
              <span className="kpi-l">{t('صافي تكلفة الفترة', 'Net cost, period')}</span>
              <b className="kpi-v">{fmtSar(totals.net, locale, false)}<small>{t('ر.س', 'SAR')}</small></b>
              <small>{t('معتمد، بعد التسويات', 'Approved, after settlements')}</small>{go}
            </Link>
          )}
        </nav>
      )}

      <div className={`home-grid${totals ? '' : ' one'}`}>
        {totals && (
          <section aria-labelledby="c-title" className="block">
            <div className="block-head"><h2 id="c-title">{t('توزيع التكلفة', 'Cost breakdown')}</h2>{ctx.perms.has('reports.view') && <Link className="link-more" href={`/reports?${period}`}>{t('لكل سيارة', 'Per vehicle')}</Link>}</div>
            <CostChart s={totals} locale={locale} t={t} pending={{ count: totals.pendingCount, amount: totals.pending }} pendingHref={ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING'} />
          </section>
        )}
        <section aria-labelledby="a-title" className="block">
          <div className="block-head"><h2 id="a-title">{t('يحتاج إجراء', 'Needs action')}</h2>{tasks.length > 0 && <span className="count-pill">{N.format(tasks.length)}</span>}</div>
          {tasks.length ? <TaskList tasks={tasks.slice(0, 3)} /> : <p className="muted">{t('لا شيء ينتظر الآن.', 'Nothing waiting right now.')}</p>}
          {tasks.length > 3 && <Link className="btn block mt-s" href="/tasks">{t(`عرض الكل (${N.format(tasks.length)})`, `View all (${tasks.length})`)}</Link>}
        </section>
      </div>
    </>
  );
}
