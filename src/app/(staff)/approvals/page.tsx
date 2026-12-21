import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { SETTLE_KIND, SOURCE, lbl } from '@/lib/labels';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { TriangleAlert } from 'lucide-react';
import { ActionForm } from '@/components/ActionForm';
import { Decide } from '@/components/Decide';
import { decideExpenseAction, bulkApproveAction, decideSettlementAction } from '@/app/actions/expenses';
import { decideEstimateAction } from '@/app/actions/issues';

export default async function Approvals({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (ctx.kind !== 'OWNER') notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const cid = ctx.user.companyId;
  const estimates = await prisma.repairEstimate.findMany({ where: { status: 'PENDING', issue: { companyId: cid } }, include: { issue: { include: { vehicle: true } } }, orderBy: { createdAt: 'asc' } });
  const expenses = await prisma.expense.findMany({ where: { companyId: cid, status: 'PENDING' }, include: { category: true, vehicle: true, allocations: { include: { vehicle: true } } }, orderBy: [{ serviceStart: 'asc' }, { id: 'asc' }] });
  const settlements = await prisma.settlement.findMany({ where: { companyId: cid, status: 'PENDING' }, include: { vehicle: true } });
  const estById = new Map((await prisma.repairEstimate.findMany({ where: { id: { in: expenses.map((e) => e.estimateId).filter(Boolean) as number[] } } })).map((e) => [e.id, e]));
  const fuel = expenses.filter((e) => e.source === 'FUEL_PROVIDER');
  const others = expenses.filter((e) => e.source !== 'FUEL_PROVIDER');
  const total = estimates.length + expenses.length + settlements.length;
  return (
    <>
      <Head title={t('الاعتمادات', 'Approvals')} sub={t(`${total} بانتظار قرارك · لا شيء يُحسب في التكلفة قبل اعتمادك`, `${total} awaiting your decision · nothing counts as cost before you approve`)} />
      {total === 0 && <section className="card"><Empty title={t('لا يوجد ما ينتظر اعتمادك', 'Nothing awaiting your approval')} /></section>}
      {estimates.length > 0 && (
        <section className="card" id="estimates" style={{ marginBottom: 20 }}>
          <h2>{t('تقديرات إصلاح غير مشمول', 'Non-covered repair estimates')}</h2>
          <div className="stack">{estimates.map((e) => (
            <div key={e.id} className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              <div><div className="row"><VCode code={e.issue.vehicle.code} /> <Link href={`/issues/${e.issueId}`}>{t('بلاغ', 'Issue')} #{e.issue.number}</Link> <b className="num">{fmtSar(e.amount, locale)}</b></div><div className="small muted">{e.note} · {fmtTime(e.createdAt, locale)}</div></div>
              <Decide action={decideEstimateAction} idName="estimateId" id={e.id} t={t} noteName="reason" />
            </div>))}</div>
        </section>
      )}
      {others.length > 0 && (() => {
        const kind = ['overrun', 'nodoc'].includes(sp.k) ? sp.k : 'all';
        const shown = others.filter((e) => kind === 'all' || (kind === 'overrun' ? e.overrun : e.docAttachmentId == null));
        const sel = shown.find((e) => e.id === Number(sp.e)) ?? shown[0] ?? null;
        const est = sel?.estimateId ? estById.get(sel.estimateId) : null;
        const qs = (o: Record<string, string>) => `/approvals?${new URLSearchParams({ ...(kind !== 'all' ? { k: kind } : {}), ...o })}`;
        const day = (e: (typeof others)[number]) => `${fmtDay(e.serviceStart, locale)}${e.serviceEnd !== e.serviceStart ? ` – ${fmtDay(e.serviceEnd, locale)}` : ''}`;
        return (
          <div className="ap" id="expenses" style={{ marginBottom: 20 }}>
            <section className="panel ap-side" aria-labelledby="ap-t">
              <div className="panel-head"><h2 id="ap-t">{t('مصاريف بانتظار قرارك', 'Expenses awaiting your decision')}</h2><span className="count-pill">{others.length}</span></div>
              <nav className="chips" aria-label={t('تصفية', 'Filter')}>
                {([['all', t('الكل', 'All'), others.length], ['overrun', t('فوق التقدير', 'Over estimate'), others.filter((e) => e.overrun).length], ['nodoc', t('بلا مستند', 'No document'), others.filter((e) => e.docAttachmentId == null).length]] as [string, string, number][])
                  .filter(([k, , n]) => k === 'all' || n > 0)
                  .map(([k, l, n]) => <Link key={k} className="chip" href={`/approvals?${new URLSearchParams(k !== 'all' ? { k } : {})}`} aria-current={kind === k ? 'true' : undefined}>{l} <b>{n}</b></Link>)}
              </nav>
              <div className="ap-list">
                {shown.map((e) => (
                  <Link key={e.id} href={qs({ e: String(e.id) }) + '#ap-detail'} className="ap-item" aria-current={sel?.id === e.id ? 'true' : undefined}>
                    <span className="ap-l"><b>{locale === 'ar' ? e.category.nameAr : e.category.nameEn}{e.vehicle && <span className="vcode" style={{ height: 20, minWidth: 26, fontSize: 12 }}>{e.vehicle.code}</span>}</b><small>{day(e)}</small></span>
                    <span className="ap-r"><b>{fmtSar(e.total, locale, false)}</b>{e.overrun ? <small className="warn-t">{t('فوق التقدير', 'Over estimate')}</small> : e.docAttachmentId == null ? <small className="muted">{t('بلا مستند', 'No document')}</small> : null}</span>
                  </Link>
                ))}
              </div>
            </section>
            <div className="ap-detail" id="ap-detail">
              {sel && (
                <article className="ap-card" key={sel.id}>
                  <header>
                    <h2>{locale === 'ar' ? sel.category.nameAr : sel.category.nameEn}</h2>
                    <p className="muted" style={{ margin: '4px 0 0' }}><Link href={`/expenses/${sel.id}`}>{sel.description}</Link></p>
                  </header>
                  <div className="ap-amount"><b>{fmtSar(sel.total, locale, false)}</b><span>{t('ر.س', 'SAR')}</span><small>{fmtSar(sel.net, locale)} + {t('ضريبة', 'VAT')} {fmtSar(sel.vat, locale)}</small></div>
                  {sel.overrun && est && (
                    <div className="overrun-box"><TriangleAlert size={20} aria-hidden="true" /><div>
                      <b>{t('الفاتورة أعلى من تقدير الإصلاح المعتمد', 'Invoice is above the approved repair estimate')}</b>
                      <p>{t('التقدير', 'Estimate')} <b>{fmtSar(est.amount, locale)}</b> · {t('الفرق', 'Difference')} <b className="warn-t">+{fmtSar(sel.total - est.amount, locale)}</b></p>
                    </div></div>
                  )}
                  <dl className="dl">
                    <dt>{t('السيارة', 'Vehicle')}</dt><dd>{sel.vehicle ? <Link href={`/vehicles/${sel.vehicleId}`}>{t(`السيارة ${sel.vehicle.code}`, `Vehicle ${sel.vehicle.code}`)}</Link> : <>{t('مشترك', 'Shared')}: {sel.allocations.map((x) => `${x.vehicle.code} (${fmtSar(x.total, locale, false)})`).join('، ')}</>}</dd>
                    <dt>{t('فترة الخدمة', 'Service period')}</dt><dd>{day(sel)}</dd>
                    <dt>{t('المستند', 'Document')}</dt><dd>{sel.docAttachmentId != null ? <Link href={`/expenses/${sel.id}`}>{t('مرفق — افتحه', 'Attached — open')}</Link> : <span className="warn-t">{t('بلا مستند', 'No document')}{sel.docException ? ` — ${sel.docException}` : ''}</span>}</dd>
                    <dt>{t('المصدر', 'Source')}</dt><dd>{lbl(SOURCE, sel.source, locale)}</dd>
                  </dl>
                  <Decide action={decideExpenseAction} idName="id" id={sel.id} t={t} small={false} overrun={sel.overrun && est ? t(`أوافق صراحة على تجاوز التقدير (${fmtSar(est.amount, 'ar')}) بمبلغ ${fmtSar(sel.total - est.amount, 'ar')}`, `I explicitly approve exceeding the estimate (${fmtSar(est.amount, 'en')}) by ${fmtSar(sel.total - est.amount, 'en')}`) : undefined} />
                </article>
              )}
            </div>
          </div>
        );
      })()}
      {settlements.length > 0 && (
        <section className="card" id="settlements">
          <h2>{t('تسويات بانتظار الاعتماد', 'Settlements awaiting approval')}</h2>
          <div className="stack">{settlements.map((s) => (
            <div key={s.id} className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              <div><div className="row"><VCode code={s.vehicle.code} /> {lbl(SETTLE_KIND, s.kind, locale)} <b className="num">− {fmtSar(s.amount, locale)}</b></div><div className="small muted">{s.source} — {s.reason} · {fmtDay(s.serviceStart, locale)} – {fmtDay(s.serviceEnd, locale)}</div></div>
              <Decide action={decideSettlementAction} idName="id" id={s.id} t={t} />
            </div>))}</div>
        </section>
      )}
      {fuel.length > 0 && (
        <section className="card" id="fuel">
          <h2>{t('عمليات وقود من المزوّد التجريبي', 'Fuel records from the demo provider')} <span className="muted small">({fuel.length})</span></h2>
          <p className="small muted">{t('سجلات تجريبية. راجعها ثم اعتمد المحدد.', 'Demo records. Review, then approve the selected.')}</p>
          <ActionForm action={bulkApproveAction} submit={t('اعتماد المحدد', 'Approve selected')}>
            <div className="table-wrap"><table>
              <thead><tr><th><span className="sr-only">{t('تحديد', 'Select')}</span></th><th>{t('السيارة', 'Vehicle')}</th><th>{t('اليوم', 'Day')}</th><th>{t('الوصف', 'Description')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
              <tbody>{fuel.map((e) => <tr key={e.id}><td><input type="checkbox" name="ids" value={e.id} defaultChecked={sp.type === 'fuel'} aria-label={`${e.vehicle?.code} ${e.serviceStart}`} /></td><td><VCode code={e.vehicle?.code ?? '—'} /></td><td className="small">{fmtDay(e.serviceStart, locale)}</td><td className="small">{e.description}</td><td className="num">{fmtSar(e.total, locale)}</td></tr>)}</tbody>
            </table></div>
          </ActionForm>
        </section>
      )}
    </>
  );
}
