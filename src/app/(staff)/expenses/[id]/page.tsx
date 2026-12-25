import { flat, idOf } from '@/lib/paging';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { fmtSar } from '@/lib/money';
import { EXP_STATUS, SOURCE, VAT_MODE, lbl } from '@/lib/labels';
import { Badge, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Decide } from '@/components/Decide';
import { Attachments } from '@/components/Attachments';
import { ExpenseFields } from '@/components/ExpenseFields';
import { decideExpenseAction, returnExpenseAction, correctExpenseAction, reopenFuelAction } from '@/app/actions/expenses';

export default async function ExpensePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('costs.view')) notFound();
  const { t, locale } = await getT();
  const id = idOf((await params).id);
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const e = await prisma.expense.findFirst({ where: { id: Number.isInteger(id) ? id : -1, companyId: cid }, include: { category: true, vehicle: true, allocations: { include: { vehicle: true } }, revisions: { orderBy: { at: 'desc' } }, issue: true, contract: true } });
  if (!e) notFound();
  const users = new Map((await prisma.user.findMany({ where: { companyId: cid } })).map((u) => [u.id, u.name]));
  const est = e.estimateId ? await prisma.repairEstimate.findUnique({ where: { id: e.estimateId } }) : null;
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid } })).sort(byCode);
  const canEdit = ctx.perms.has('expenses.create') && ['PENDING', 'RETURNED'].includes(e.status);
  const locked = e.category.key === 'rent' || e.category.key === 'fuel';
  // «غير خاضع» يُحفظ بنسبة صفر، فنقترح 15 إن غُيّر أساسه. وصفر على مبلغ خاضع نسبة فعلية تبقى كما هي.
  const vatRate = e.vatMode === 'EXEMPT' ? '15' : String(e.vatRateBp / 100);
  const amountForForm = e.vatMode === 'EXCLUSIVE' ? e.net : e.total;
  return (
    <>
      <Head title={e.description} crumbs={[{ href: '/expenses', label: t('المصاريف', 'Expenses') }]} sub={<span className="row">{locale === 'ar' ? e.category.nameAr : e.category.nameEn} <Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge>{e.overrun && <Badge tone="hot">{t('أعلى من التقدير', 'Above estimate')}</Badge>}</span>} />
      {sp.created && <div className="notice ok">{t('سُجّل المصروف وأُرسل لاعتماد المالك. لا يدخل التكلفة قبل الاعتماد.', 'Expense recorded and sent for owner approval. It does not count before approval.')}</div>}
      {e.status === 'RETURNED' && <div className="notice warn">{t('معاد للمراجعة: غير محسوب في التكلفة حتى يُصحّح ويُعتمد. السبب:', 'Returned for review: not counted until corrected and approved. Reason:')} {e.reviewNote}</div>}
      <div className="grid g-side">
        <div className="stack">
          <section className="card">
            <div className="grid g2">
              <dl className="dl">
                <dt>{t('السيارة', 'Vehicle')}</dt><dd>{e.vehicle ? <Link href={`/vehicles/${e.vehicle.id}?tab=money`}><VCode code={e.vehicle.code} plate={e.vehicle.plate} /></Link> : t('مصروف مشترك', 'Shared expense')}</dd>
                <dt>{t('المصدر', 'Source')}</dt><dd>{lbl(SOURCE, e.source, locale)}{e.sourceRef && <div className="tiny muted ltr">{e.sourceRef}</div>}</dd>
                <dt>{t('تاريخ المستند', 'Document date')}</dt><dd>{fmtDay(e.docDate, locale)}</dd>
                <dt>{t('فترة الخدمة', 'Service period')}</dt><dd>{fmtDay(e.serviceStart, locale)}{e.serviceEnd !== e.serviceStart && ` – ${fmtDay(e.serviceEnd, locale)}`}</dd>
                {e.issue && <><dt>{t('البلاغ', 'Issue')}</dt><dd><Link href={`/issues/${e.issue.id}`}>#{e.issue.number}</Link>{est && <span className="muted small"> · {t('التقدير المعتمد', 'approved estimate')} {fmtSar(est.amount, locale)}</span>}</dd></>}
                {e.contract && <><dt>{t('العقد', 'Contract')}</dt><dd><Link href={`/contracts/${e.contract.id}`}>{e.contract.number}</Link></dd></>}
              </dl>
              <table><tbody>
                <tr><td>{t('الصافي', 'Net')}</td><td className="num">{fmtSar(e.net, locale)}</td></tr>
                <tr><td>{t('الضريبة', 'VAT')} ({e.vatRateBp / 100}%)</td><td className="num">{fmtSar(e.vat, locale)}</td></tr>
                <tr><td className="strong">{t('الإجمالي', 'Total')}</td><td className="num strong">{fmtSar(e.total, locale)}</td></tr>
                <tr><td colSpan={2} className="tiny muted">{lbl(VAT_MODE, e.vatMode, locale)}</td></tr>
              </tbody></table>
            </div>
            {e.allocations.length > 0 && (<>
              <h3 className="mt">{t('التوزيع على السيارات', 'Allocation')}</h3>
              <div className="table-wrap"><table><thead><tr><th>{t('السيارة', 'Vehicle')}</th><th className="num">{t('الصافي', 'Net')}</th><th className="num">{t('الضريبة', 'VAT')}</th><th className="num">{t('الإجمالي', 'Total')}</th></tr></thead>
                <tbody>{e.allocations.map((a) => <tr key={a.id}><td><VCode code={a.vehicle.code} /></td><td className="num">{fmtSar(a.net, locale)}</td><td className="num">{fmtSar(a.vat, locale)}</td><td className="num">{fmtSar(a.total, locale)}</td></tr>)}</tbody>
                <tfoot><tr><td>{t('المجموع', 'Sum')}</td><td className="num">{fmtSar(e.allocations.reduce((s, a) => s + a.net, 0), locale)}</td><td className="num">{fmtSar(e.allocations.reduce((s, a) => s + a.vat, 0), locale)}</td><td className="num">{fmtSar(e.allocations.reduce((s, a) => s + a.total, 0), locale)}</td></tr></tfoot>
              </table></div>
              <p className="tiny muted">{t('يُحسب التوزيع فقط، لا الأصل والتوزيع معًا.', 'Only the allocations are counted, never the original plus allocations.')}</p>
            </>)}
            {e.docException && <p className="small muted">{t('بلا مستند مرفوع:', 'No uploaded document:')} {e.docException}</p>}
            <p className="tiny muted">{t('أنشأه', 'Created by')} <bdi>{users.get(e.createdById)}</bdi> · {fmtTime(e.createdAt, locale)}{e.decidedById && <> · {t('قرار', 'Decision by')} <bdi>{users.get(e.decidedById)}</bdi> {e.decidedAt && fmtTime(e.decidedAt, locale)}</>}{e.reviewNote && e.status !== 'RETURNED' && <> · {e.reviewNote}</>}</p>
          </section>
          <section className="card"><h2>{t('المستندات', 'Documents')}</h2><Attachments ctx={ctx} entity="expense" entityId={e.id} canUpload={ctx.perms.has('expenses.create') && (ctx.kind === 'OWNER' || !['APPROVED', 'REJECTED'].includes(e.status))} t={t} /></section>
          {e.revisions.length > 0 && (
            <section className="card"><h2>{t('سجل التعديلات', 'Revision history')}</h2>
              <ul className="timeline">{e.revisions.map((r) => { const b = JSON.parse(r.before); return <li key={r.id}><div>{t('القيمة السابقة', 'Previous value')}: <b>{fmtSar(b.total, locale)}</b> ({lbl(EXP_STATUS, b.status, locale)})</div><div className="small">{r.reason}</div><div className="when"><bdi>{users.get(r.byId)}</bdi> · {fmtTime(r.at, locale)}</div></li>; })}</ul>
            </section>
          )}
          {canEdit && (
            <section className="card">
              <h2>{t('تصحيح المصروف', 'Correct the expense')}</h2>
              <ActionForm action={correctExpenseAction} submit={t('حفظ التصحيح وإرساله للاعتماد', 'Save correction and send for approval')}>
                <input type="hidden" name="id" value={e.id} /><input type="hidden" name="rev" value={e.rev} />
                <div className="form-grid">
                  {locked ? <><input type="hidden" name="mode" value="single" /><input type="hidden" name="vehicleId" value={e.vehicleId ?? ''} /></> : null}
                  {locked ? (
                    <>
                      <label className="field full"><span>{t('الوصف', 'Description')}</span><input name="description" defaultValue={e.description} required /></label>
                      <label className="field"><span>{t('تاريخ المستند', 'Document date')}</span><input type="date" name="docDate" defaultValue={e.docDate} required /></label>
                      <div className="row"><label className="field" style={{ flex: 1 }}><span>{t('من', 'From')}</span><input type="date" name="serviceStart" defaultValue={e.serviceStart} required /></label><label className="field" style={{ flex: 1 }}><span>{t('إلى', 'To')}</span><input type="date" name="serviceEnd" defaultValue={e.serviceEnd} /></label></div>
                      <label className="field"><span>{t('أساس الضريبة', 'VAT basis')}</span><select name="vatMode" defaultValue={e.vatMode}><option value="INCLUSIVE">{lbl(VAT_MODE, 'INCLUSIVE', locale)}</option><option value="EXCLUSIVE">{lbl(VAT_MODE, 'EXCLUSIVE', locale)}</option><option value="EXEMPT">{lbl(VAT_MODE, 'EXEMPT', locale)}</option></select></label>
                      <div className="row"><label className="field" style={{ flex: 2 }}><span>{t('المبلغ', 'Amount')}</span><input name="amount" defaultValue={(amountForForm / 100).toFixed(2)} required /></label><label className="field" style={{ flex: 1 }}><span>{t('نسبة الضريبة ٪', 'VAT %')}</span><input name="vatRate" defaultValue={vatRate} /></label></div>
                    </>
                  ) : (
                    <ExpenseFields t={t} vehicles={vehicles} d={{ vehicleId: e.vehicleId, description: e.description, docDate: e.docDate, serviceStart: e.serviceStart, serviceEnd: e.serviceEnd, vatMode: e.vatMode, vatRate, amount: (amountForForm / 100).toFixed(2), allocations: e.allocations.map((a) => ({ vehicleId: a.vehicleId, amount: (a.total / 100).toFixed(2) })) }} />
                  )}
                  <label className="field full"><span>{t('سبب التعديل', 'Reason for change')}</span><input name="reason" required /></label>
                </div>
              </ActionForm>
            </section>
          )}
        </div>
        <aside className="stack">
          {ctx.kind === 'OWNER' && e.status === 'PENDING' && (
            <section className="card">
              <h2>{t('قرار الاعتماد', 'Approval decision')}</h2>
              <Decide action={decideExpenseAction} idName="id" id={e.id} rev={e.rev} t={t} small={false} overrun={e.overrun && est ? t(`أوافق صراحة على تجاوز التقدير المعتمد (${fmtSar(est.amount, 'ar')}) بمبلغ ${fmtSar(e.total - est.amount, 'ar')}`, `I explicitly approve exceeding the approved estimate (${fmtSar(est.amount, 'en')}) by ${fmtSar(e.total - est.amount, 'en')}`) : undefined} />
            </section>
          )}
          {ctx.kind === 'OWNER' && e.status === 'RETURNED' && (
            <section className="card">
              <h2>{t('رفض نهائي', 'Reject')}</h2>
              <p className="small muted">{t('إذا لا حاجة لتصحيحه: يُرفض ويبقى سجله، ولا يدخل التكلفة.', 'If no correction is needed: it is rejected, its record stays, and it does not count as cost.')}</p>
              <ActionForm action={decideExpenseAction} submit={t('رفض', 'Reject')} submitClass="btn danger">
                <input type="hidden" name="id" value={e.id} /><input type="hidden" name="rev" value={e.rev} /><input type="hidden" name="decision" value="reject" />
                <input name="note" placeholder={t('سبب الرفض', 'Rejection reason')} aria-label={t('سبب الرفض', 'Rejection reason')} maxLength={500} required />
              </ActionForm>
            </section>
          )}
          {ctx.kind === 'OWNER' && e.status === 'REJECTED' && e.source === 'FUEL_PROVIDER' && (
            <section className="card">
              <h2>{t('إعادة فتح العملية', 'Reopen the transaction')}</h2>
              <p className="small muted">{t('إذا رُفضت بالخطأ: ترجع بانتظار الاعتماد. المزامنة لا تعيد عملية مسجلة من قبل.', 'If it was rejected by mistake: it goes back to awaiting approval. A sync does not bring back an already recorded transaction.')}</p>
              <ActionForm action={reopenFuelAction} submit={t('إعادة فتح', 'Reopen')}>
                <input type="hidden" name="id" value={e.id} />
                <input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} maxLength={500} required />
              </ActionForm>
            </section>
          )}
          {e.status === 'APPROVED' && ctx.perms.has('expenses.return') && (
            <section className="card">
              <h2>{t('إعادة للمراجعة', 'Return for review')}</h2>
              <p className="small muted">{t('يخرج من التكلفة فورًا، وتُحفظ القيمة الحالية، ثم يُعاد احتسابه بعد اعتماد التصحيح.', 'It leaves the cost immediately; the current value is kept; it counts again after the correction is approved.')}</p>
              <ActionForm action={returnExpenseAction} submit={t('إعادة للمراجعة', 'Return for review')} submitClass="btn danger">
                <input type="hidden" name="id" value={e.id} />
                <input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} required />
              </ActionForm>
            </section>
          )}
        </aside>
      </div>
    </>
  );
}
