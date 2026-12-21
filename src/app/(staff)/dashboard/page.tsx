import Link from 'next/link';
import { staffCtx } from '@/lib/current';
import { getT, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { displayStatus, lbl, ORDERS_STATUS } from '@/lib/labels';
import { computeCosts, sumCosts } from '@/server/costs';
import { computeAlerts } from '@/server/alerts';
import { fleetCounts, vehiclesWithCustody } from '@/server/views';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { Period } from '@/components/Period';

export default async function Dashboard({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const canV = ctx.perms.has('vehicles.view');
  const canCost = ctx.perms.has('costs.view');
  const q = (sp.q ?? '').trim();
  const filter = sp.status ?? 'all';

  const vs = canV ? await vehiclesWithCustody(ctx) : [];
  const counts = fleetCounts(vs);
  const costs = canCost ? await computeCosts(cid, from, to, vs.map((v) => v.id)) : null;
  const totals = costs ? sumCosts([...costs.values()]) : null;
  const openIssues = await prisma.issue.count({ where: { companyId: cid, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
  const pendingExp = await prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } });
  const pendingEst = await prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } });
  const alerts = await computeAlerts(cid);
  const alertByVehicle = new Map<number, string>();
  for (const a of alerts) if (a.vehicleId && !alertByVehicle.has(a.vehicleId)) alertByVehicle.set(a.vehicleId, locale === 'ar' ? a.ar : a.en);
  const N = nf(locale);

  const list = vs.filter((v) => {
    const s = displayStatus(v.opStatus, v.custody?.status);
    if (filter === 'working' && !(v.opStatus === 'ACTIVE' && v.custody && v.custody.status !== 'PENDING_PICKUP')) return false;
    if (filter === 'available' && !(v.opStatus === 'ACTIVE' && (!v.custody || v.custody.status === 'PENDING_PICKUP'))) return false;
    if (filter === 'stopped' && v.opStatus === 'ACTIVE') return false;
    if (q && !`${v.code} ${v.plate} ${v.make} ${v.model} ${v.custody?.driver.name ?? ''} ${s.ar} ${s.en}`.toLowerCase().includes(q.toLowerCase())) return false;
    return true;
  });
  const base = { from, to };
  const href = (o: Record<string, string>) => `/dashboard?${new URLSearchParams({ ...base, ...(q ? { q } : {}), status: filter, ...o })}`;

  return (
    <>
      <Head
        title={t('لوحة الأسطول', 'Fleet board')}
        sub={t('حالة كل سيارة وكم تكلّف، للفترة المختارة.', 'Every vehicle’s status and cost for the selected period.')}
        actions={<Period path="/dashboard" from={from} to={to} t={t} />}
      />
      <section className="kpis" aria-label={t('ملخص', 'Summary')}>
        <div className="kpi accent">
          <div className="label">{t('حالة الأسطول', 'Fleet status')}</div>
          <div className="value">{N.format(counts.working)} <small className="small">/ {N.format(counts.total)}</small></div>
          <div className="sub">{t('عاملة', 'working')} · {N.format(counts.available + counts.reserved)} {t('متاحة', 'available')} · {N.format(counts.stopped)} {t('متوقفة', 'stopped')}</div>
          <div className="fleet-bar" aria-hidden="true">
            <span style={{ width: `${(counts.working / Math.max(1, counts.total)) * 100}%`, background: 'var(--orange)' }} />
            <span style={{ width: `${((counts.available + counts.reserved) / Math.max(1, counts.total)) * 100}%`, background: '#6fbf8f' }} />
            <span style={{ width: `${(counts.stopped / Math.max(1, counts.total)) * 100}%`, background: '#7d786b' }} />
          </div>
        </div>
        {totals && (
          <Link className="kpi hot" href={`/reports?${new URLSearchParams({ from, to })}`}>
            <div className="label">{t('صافي التكلفة المعتمدة', 'Net approved cost')}</div>
            <div className="value">{fmtSar(totals.net, locale, false)}</div>
            <div className="sub">{t('ر.س شامل الضريبة · بعد التسويات', 'SAR incl. VAT · after settlements')}</div>
          </Link>
        )}
        <Link className="kpi" href="/issues">
          <div className="label">{t('البلاغات المفتوحة', 'Open issues')}</div>
          <div className="value">{N.format(openIssues)}</div>
          <div className="sub">{t('قيد المتابعة', 'being handled')}</div>
        </Link>
        <Link className="kpi" href={ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING'}>
          <div className="label">{t('بانتظار الاعتماد', 'Awaiting approval')}</div>
          <div className="value">{N.format(pendingExp + pendingEst)}</div>
          <div className="sub">{N.format(pendingExp)} {t('مصروف', 'expenses')} · {N.format(pendingEst)} {t('تقدير إصلاح', 'repair estimates')}</div>
        </Link>
        <a className="kpi" href="#alerts">
          <div className="label">{t('تنبيهات العقود والعداد', 'Contract & odometer alerts')}</div>
          <div className="value">{N.format(alerts.length)}</div>
          <div className="sub">{N.format(alerts.filter((a) => a.severity === 'high').length)} {t('عاجلة', 'urgent')}</div>
        </a>
      </section>

      {totals && (totals.pendingCount > 0 || totals.returnedCount > 0) && (
        <div className="notice warn mt">
          {t(
            `غير محسوب في التكلفة: ${N.format(totals.pendingCount)} مصروف بانتظار الاعتماد (${fmtSar(totals.pending, 'ar')})${totals.returnedCount ? ` و${N.format(totals.returnedCount)} معاد للمراجعة (${fmtSar(totals.returned, 'ar')})` : ''}.`,
            `Not counted in cost: ${totals.pendingCount} pending expense(s) (${fmtSar(totals.pending, 'en')})${totals.returnedCount ? ` and ${totals.returnedCount} returned for review (${fmtSar(totals.returned, 'en')})` : ''}.`,
          )}
        </div>
      )}

      <div className="grid g-side mt">
        <section className="card flush" aria-labelledby="vh">
          <div className="row between" style={{ padding: '14px 16px 10px' }}>
            <h2 id="vh" style={{ margin: 0 }}>{t('السيارات', 'Vehicles')}</h2>
            <form method="get" action="/dashboard" className="row">
              <input type="hidden" name="from" value={from} />
              <input type="hidden" name="to" value={to} />
              <input type="hidden" name="status" value={filter} />
              <input name="q" defaultValue={q} placeholder={t('بحث: رقم، لوحة، مندوب', 'Search: number, plate, driver')} aria-label={t('بحث', 'Search')} style={{ width: 220 }} />
            </form>
          </div>
          <div className="pill-filter" style={{ padding: '0 16px 12px' }}>
            {[
              ['all', t('الكل', 'All')], ['working', t('عاملة', 'Working')], ['available', t('متاحة', 'Available')], ['stopped', t('متوقفة', 'Stopped')],
            ].map(([k, l]) => <Link key={k} href={href({ status: k })} aria-current={filter === k ? 'true' : undefined}>{l}</Link>)}
          </div>
          {list.length === 0 ? (
            <Empty title={vs.length ? t('لا توجد سيارات مطابقة', 'No matching vehicles') : t('لا توجد سيارات بعد', 'No vehicles yet')}>
              {!vs.length && ctx.perms.has('vehicles.manage') && <Link className="btn primary mt-s" href="/vehicles/new">{t('أضف سيارة', 'Add a vehicle')}</Link>}
            </Empty>
          ) : (
            <div className="table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>{t('السيارة', 'Vehicle')}</th>
                    <th>{t('الحالة', 'Status')}</th>
                    <th>{t('المندوب', 'Driver')}</th>
                    {costs && <th className="num">{t('تكلفة الفترة', 'Period cost')}</th>}
                    {costs && <th className="num hide-m">{t('لكل طلب', 'Per order')}</th>}
                    <th className="hide-m">{t('تنبيه', 'Alert')}</th>
                  </tr>
                </thead>
                <tbody>
                  {list.map((v) => {
                    const s = displayStatus(v.opStatus, v.custody?.status);
                    const c = costs?.get(v.id);
                    return (
                      <tr key={v.id}>
                        <td><Link className="rowlink" href={`/vehicles/${v.id}?${new URLSearchParams({ from, to })}`}><VCode code={v.code} plate={v.plate} /></Link></td>
                        <td><Badge tone={s.tone}>{s[locale]}</Badge></td>
                        <td>{v.custody ? v.custody.driver.name : <span className="muted">—</span>}</td>
                        {c && <td className="num">{fmtSar(c.net, locale)}</td>}
                        {c && <td className="num hide-m">{c.perOrder != null ? fmtSar(c.perOrder, locale) : <span className="muted small">{lbl(ORDERS_STATUS, c.orders.status, locale)}</span>}</td>}
                        <td className="hide-m small">{alertByVehicle.get(v.id) ? <span style={{ color: 'var(--orange-ink)' }}>{alertByVehicle.get(v.id)}</span> : <span className="muted">—</span>}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>
        <aside className="stack">
          <section className="card" id="alerts" aria-labelledby="al">
            <h2 id="al">{t('التنبيهات', 'Alerts')}</h2>
            {alerts.length === 0 ? <p className="muted small">{t('لا توجد تنبيهات.', 'No alerts.')}</p> : (
              <ul className="timeline">
                {alerts.slice(0, 8).map((a, i) => (
                  <li key={i} className={a.severity === 'high' ? 'hot' : ''}>
                    <Link href={a.link} style={{ textDecoration: 'none' }}>{locale === 'ar' ? a.ar : a.en}</Link>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <section className="card">
            <h2>{t('مثال العرض: السيارة 12', 'Demo example: vehicle 12')}</h2>
            <p className="small muted">{t('نوفمبر 2026: إيجار ووقود وإصلاح معتمد، مع 400 طلب مطابق.', 'November 2026: approved rent, fuel and repair, with 400 matched orders.')}</p>
            {(() => {
              const v12 = vs.find((v) => v.code === '12');
              return v12 ? <Link className="btn dark small" href={`/vehicles/${v12.id}?from=2026-11-01&to=2026-11-30`}>{t('افتح ملف السيارة 12', 'Open vehicle 12')}</Link> : null;
            })()}
          </section>
        </aside>
      </div>
    </>
  );
}
