import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { SETTLE_KIND, SOURCE, lbl } from '@/lib/labels';
import { Badge, Empty, Head, VCode } from '@/components/ui';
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
      <Head title={t('الاعتمادات', 'Approvals')} sub={t('لا شيء يدخل التكلفة قبل اعتمادك، بما فيه الإيجار والوقود القادم من الربط.', 'Nothing counts as cost before your approval, including rent and fuel from the provider.')} />
      {total === 0 && <section className="card"><Empty title={t('لا يوجد ما ينتظر اعتمادك', 'Nothing awaiting your approval')} /></section>}
      {estimates.length > 0 && (
        <section className="card" id="estimates">
          <h2>{t('تقديرات إصلاح غير مشمول', 'Non-covered repair estimates')}</h2>
          <div className="stack">{estimates.map((e) => (
            <div key={e.id} className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 12 }}>
              <div><div className="row"><VCode code={e.issue.vehicle.code} /> <Link href={`/issues/${e.issueId}`}>{t('بلاغ', 'Issue')} #{e.issue.number}</Link> <b className="num">{fmtSar(e.amount, locale)}</b></div><div className="small muted">{e.note} · {fmtTime(e.createdAt, locale)}</div></div>
              <Decide action={decideEstimateAction} idName="estimateId" id={e.id} t={t} noteName="reason" />
            </div>))}</div>
        </section>
      )}
      {others.length > 0 && (
        <section className="card" id="expenses">
          <h2>{t('مصاريف بانتظار الاعتماد', 'Expenses awaiting approval')}</h2>
          <div className="stack">{others.map((e) => {
            const est = e.estimateId ? estById.get(e.estimateId) : null;
            return (
              <div key={e.id} className="row between" style={{ borderTop: '1px solid var(--line)', paddingTop: 12, alignItems: 'flex-start' }}>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="row">{e.vehicle ? <VCode code={e.vehicle.code} /> : <Badge tone="info">{t('مشترك', 'Shared')}: {e.allocations.map((a) => `${a.vehicle.code} (${fmtSar(a.total, locale, false)})`).join('، ')}</Badge>} <Link href={`/expenses/${e.id}`}>{e.description}</Link></div>
                  <div className="small muted">{locale === 'ar' ? e.category.nameAr : e.category.nameEn} · {lbl(SOURCE, e.source, locale)} · {t('فترة الخدمة', 'service')} {fmtDay(e.serviceStart, locale)}{e.serviceEnd !== e.serviceStart && ` – ${fmtDay(e.serviceEnd, locale)}`}</div>
                  <div className="strong num mt-s">{fmtSar(e.total, locale)}</div>
                </div>
                <Decide action={decideExpenseAction} idName="id" id={e.id} t={t} overrun={e.overrun && est ? t(`أوافق صراحة على تجاوز التقدير (${fmtSar(est.amount, 'ar')}) بمبلغ ${fmtSar(e.total - est.amount, 'ar')}`, `I explicitly approve exceeding the estimate (${fmtSar(est.amount, 'en')}) by ${fmtSar(e.total - est.amount, 'en')}`) : undefined} />
              </div>);
          })}</div>
        </section>
      )}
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
