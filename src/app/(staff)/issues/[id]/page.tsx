import { idOf } from '@/lib/paging';
import { Fragment } from 'react';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { effectivePerms } from '@/lib/perms';
import { todayRiyadh } from '@/lib/time';
import { ISSUE_TYPE, STAGE_KIND_TONE, COVERAGE, EST_STATUS, EXP_STATUS, SERVICE, lbl, stageName } from '@/lib/labels';
import { getIssueForCtx } from '@/server/issues';
import { activeContractFor } from '@/server/views';
import { NotFoundError } from '@/lib/errors';
import { Badge, Change, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Decide } from '@/components/Decide';
import { Attachments } from '@/components/Attachments';
import { stageAction, assignIssueAction, issueDetailsAction, issueNoteAction, estimateAction, decideEstimateAction } from '@/app/actions/issues';

export default async function IssuePage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const id = idOf((await params).id);
  let issue;
  try { issue = await getIssueForCtx(ctx, Number.isInteger(id) ? id : -1); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  const cid = ctx.user.companyId;
  const manage = ctx.perms.has('issues.manage');
  const accident = issue.accidentId ? await prisma.accident.findUnique({ where: { id: issue.accidentId }, select: { id: true, number: true } }) : null;
  const closed = ['CLOSED', 'CANCELLED'].includes(issue.stage.kind);
  const allStages = await prisma.issueStage.findMany({ where: { companyId: cid }, orderBy: { order: 'asc' } });
  const stages = allStages.filter((s) => !s.archived);
  const events = await prisma.issueEvent.findMany({ where: { issueId: id }, orderBy: { at: 'asc' } });
  const users = await prisma.user.findMany({ where: { companyId: cid }, include: { role: true } });
  const uname = new Map(users.map((u) => [u.id, u.name]));
  const assignable = users.filter((u) => u.active && effectivePerms(u.role.kind, u.role.permissions).has('issues.manage'));
  const estimates = await prisma.repairEstimate.findMany({ where: { issueId: id }, orderBy: { id: 'desc' } });
  const canCost = ctx.perms.has('costs.view');
  const expenses = canCost ? await prisma.expense.findMany({ where: { issueId: id }, include: { category: true } }) : [];
  const links = await prisma.contractVehicle.findMany({ where: { vehicleId: issue.vehicleId }, include: { contract: { include: { services: true, office: true } } } });
  const contract = activeContractFor(links, todayRiyadh()) as null | (typeof links)[number]['contract'];
  const approvedEst = estimates.find((e) => e.status === 'APPROVED');
  const hasInvoice = expenses.some((e) => e.status !== 'REJECTED' && e.category.key === 'repair');
  const evLabel = (k: string) => ({ CREATED: t('أُنشئ البلاغ', 'Issue created'), STAGE: t('تغيير المرحلة', 'Stage changed'), ASSIGN: t('إسناد', 'Assigned'), NOTE: t('ملاحظة', 'Note'), COVERAGE: t('الشمول', 'Coverage'), ESTIMATE: t('تقدير', 'Estimate'), INVOICE: t('فاتورة', 'Invoice') } as Record<string, string>)[k] ?? k;
  // مبلغ التقدير والفاتورة في السجل يتبع صلاحية «عرض المبالغ» مثل لوحة المصاريف أسفل الصفحة
  const evVal = (v: string | null, kind: string) => v == null ? '' : (kind === 'ESTIMATE' || kind === 'INVOICE') && /^\d+$/.test(v) && !canCost ? '' : kind === 'STAGE' || kind === 'CREATED' ? stageName(allStages, v, locale) : /^\d+$/.test(v) && v.length > 3 ? fmtSar(Number(v), locale) : COVERAGE[v] ? lbl(COVERAGE, v, locale) : EST_STATUS[v] ? lbl(EST_STATUS, v, locale) : v;

  return (
    <>
      <Head
        title={t(`بلاغ #${issue.number}`, `Issue #${issue.number}`)}
        crumbs={[{ href: '/issues', label: t('البلاغات', 'Issues') }]}
        sub={<span className="row"><Link href={`/vehicles/${issue.vehicleId}?tab=issues`}><VCode code={issue.vehicle.code} plate={issue.vehicle.plate} /></Link> {lbl(ISSUE_TYPE, issue.type, locale)} <Badge tone={STAGE_KIND_TONE[issue.stage.kind]}>{locale === 'ar' ? issue.stage.nameAr : issue.stage.nameEn}</Badge> <Badge tone={COVERAGE[issue.coverage].tone}>{lbl(COVERAGE, issue.coverage, locale)}</Badge></span>}
      />
      {issue.unusable && issue.vehicle.opStatus === 'ACTIVE' && !closed && (
        <div className="notice bad">{t('أفاد المبلّغ أن السيارة لا تصلح للاستخدام، وحالتها ما زالت «صالحة للتشغيل». قرار تغيير الحالة لك من ملف السيارة.', 'The reporter says the vehicle is unusable, and it is still marked roadworthy. Changing the status is your decision, from the vehicle file.')} <Link href={`/vehicles/${issue.vehicleId}`}>{t('افتح ملف السيارة', 'Open vehicle')}</Link></div>
      )}
      {accident && <div className="notice">{t(`بلاغ إصلاح ناتج عن الحادث #${accident.number}. صور الحادث ومستنداته محفوظة في سجله.`, `Repair issue from accident #${accident.number}. The accident photos and documents are kept in its record.`)} {ctx.perms.has('accidents.view') && <Link className="link" href={`/accidents/${accident.id}`}>{t('فتح الحادث', 'Open accident')}</Link>}</div>}
      {issue.type === 'ACCIDENT' && !accident && ctx.perms.has('accidents.manage') && <div className="notice warn">{t('بلاغ قديم من نوع «حادث».', 'An older issue of type “Accident”.')} <Link className="link" href={`/accidents/new?issue=${id}`}>{t('تسجيله في قسم الحوادث وربطه', 'Record it in Accidents and link it')}</Link></div>}
      <div className="grid g-side">
        <div className="stack">
          <section className="card">
            <h2>{t('الوصف', 'Description')}</h2>
            <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{issue.description}</p>
            <dl className="dl small">
              <dt>{t('المبلّغ', 'Reporter')}</dt><dd>{issue.reporter.name}</dd>
              <dt>{t('التاريخ', 'Date')}</dt><dd>{fmtTime(issue.createdAt, locale)}</dd>
              <dt>{t('آخر تحديث', 'Updated')}</dt><dd>{fmtTime(issue.updatedAt, locale)}</dd>
              <dt>{t('جهة الإصلاح', 'Repair party')}</dt><dd>{issue.repairParty ?? '—'}</dd>
              <dt>{t('الموعد المتوقع', 'Expected')}</dt><dd>{issue.expectedAt ? fmtDay(issue.expectedAt, locale) : '—'}</dd>
              {issue.cancelReason && <><dt>{t('سبب الإلغاء', 'Cancellation reason')}</dt><dd>{issue.cancelReason}</dd></>}
            </dl>
          </section>
          <section className="card">
            <h2>{t('سجل المتابعة', 'Follow-up log')}</h2>
            <ul className="timeline">
              {events.map((e) => (
                <li key={e.id} className={e.kind === 'CREATED' ? 'hot' : ''}>
                  <div><b>{evLabel(e.kind)}</b>{(e.fromVal || e.toVal) && <>: {e.fromVal && e.toVal ? <Change from={evVal(e.fromVal, e.kind)} to={evVal(e.toVal, e.kind)} locale={locale} /> : <bdi>{evVal(e.fromVal ?? e.toVal, e.kind)}</bdi>}</>}</div>
                  {e.note && <div className="small"><bdi>{e.note}</bdi></div>}
                  <div className="when"><bdi>{uname.get(e.byId)}</bdi> · {fmtTime(e.at, locale)}</div>
                </li>
              ))}
            </ul>
            {(manage || ctx.user.id === issue.assigneeId) && !closed && (
              <ActionForm action={issueNoteAction} submit={t('إضافة', 'Add')} submitClass="btn small">
                <input type="hidden" name="id" value={id} />
                <textarea name="note" placeholder={t('ملاحظة متابعة', 'Follow-up note')} aria-label={t('ملاحظة', 'Note')} />
              </ActionForm>
            )}
          </section>
          <section className="card"><h2>{t('المرفقات', 'Attachments')}</h2><Attachments ctx={ctx} entity="issue" entityId={id} canUpload={manage} t={t} /></section>
          {canCost && (
            <section className="card">
              <h2>{t('التكاليف المرتبطة', 'Related costs')}</h2>
              {issue.coverage === 'COVERED' ? (
                <div className="notice ok small">{t('مشمول بالعقد: يُتابع كخدمة مستحقة من مكتب التأجير، ولا يُسجّل تكلفة إضافية على الشركة.', 'Covered by the contract: followed up as a service owed by the rental office; no extra cost is recorded.')}</div>
              ) : (
                <>
                  <h3>{t('تقديرات الإصلاح', 'Repair estimates')}</h3>
                  {estimates.length === 0 ? <p className="muted small">{t('لا يوجد تقدير. الإصلاح غير المشمول يبدأ بتقدير يوافق عليه المالك.', 'No estimate. A non-covered repair starts with an estimate the owner approves.')}</p> : (
                    <div className="table-wrap"><table><tbody>{estimates.map((e) => (<Fragment key={e.id}>
                      <tr>
                        <td className="num strong">{fmtSar(e.amount, locale)}</td>
                        <td className="small">{e.note}{e.decisionReason && <div className="muted tiny">{e.decisionReason}</div>}</td>
                        <td><Badge tone={EST_STATUS[e.status].tone}>{lbl(EST_STATUS, e.status, locale)}</Badge></td>
                      </tr>
                      {/* القرار في سطر كامل تحت التقدير: عمود رابع كان يخرج عن شاشة الجوال */}
                      {e.status === 'PENDING' && ctx.kind === 'OWNER' && <tr><td colSpan={3}><Decide action={decideEstimateAction} idName="estimateId" id={e.id} t={t} noteName="reason" /></td></tr>}
                    </Fragment>))}</tbody></table></div>
                  )}
                  {ctx.perms.has('expenses.create') && manage && !closed && !estimates.some((e) => e.status === 'PENDING') && !hasInvoice && (
                    <ActionForm action={estimateAction} submit={t('إرسال تقدير للمالك', 'Send estimate to owner')} submitClass="btn small" className="mt-s">
                      <input type="hidden" name="id" value={id} />
                      <div className="row"><input name="amount" inputMode="decimal" placeholder={t('المبلغ شامل الضريبة', 'Amount incl. VAT')} aria-label={t('المبلغ', 'Amount')} style={{ width: 170 }} required /><input name="note" placeholder={t('وصف الإصلاح', 'Repair description')} aria-label={t('الوصف', 'Description')} style={{ flex: 1, minWidth: 160 }} /></div>
                    </ActionForm>
                  )}
                  <h3 className="mt">{t('فاتورة الإصلاح الفعلية', 'Actual repair invoice')}</h3>
                  {expenses.length === 0 ? <p className="muted small">{t('لم تُسجّل فاتورة.', 'No invoice recorded.')}</p> : (
                    <div className="table-wrap"><table><tbody>{expenses.map((e) => (
                      <tr key={e.id}><td><Link href={`/expenses/${e.id}`}>{e.description}</Link>{e.overrun && <div className="tiny warn-t">{t('أعلى من التقدير المعتمد — تحتاج موافقة صريحة', 'Above the approved estimate — needs explicit approval')}</div>}</td><td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td><td className="num">{fmtSar(e.total, locale)}</td></tr>
                    ))}</tbody></table></div>
                  )}
                  {approvedEst && !hasInvoice && ctx.perms.has('expenses.create') && <Link className="btn small mt-s" href={`/expenses/new?issue=${id}`}>{t('تسجيل الفاتورة الفعلية', 'Record actual invoice')}</Link>}
                </>
              )}
            </section>
          )}
        </div>
        <aside className="stack">
          {manage && !closed && (
            <section className="card">
              <h2>{t('المرحلة', 'Stage')}</h2>
              <ActionForm action={stageAction} submit={t('تحديث', 'Update')} submitClass="btn small primary">
                <input type="hidden" name="id" value={id} />
                <div className="stack">
                  <select name="stageId" defaultValue={issue.stageId} aria-label={t('المرحلة', 'Stage')}>{stages.map((s) => <option key={s.id} value={s.id}>{locale === 'ar' ? s.nameAr : s.nameEn}</option>)}</select>
                  <input name="note" placeholder={t('ملاحظة (مطلوبة عند الإلغاء)', 'Note (required to cancel)')} aria-label={t('ملاحظة', 'Note')} />
                </div>
              </ActionForm>
            </section>
          )}
          {manage && !closed && (
            <section className="card">
              <h2>{t('المسؤول المكلّف', 'Assignee')}</h2>
              <ActionForm action={assignIssueAction} submit={t('إسناد', 'Assign')} submitClass="btn small">
                <input type="hidden" name="id" value={id} />
                <select name="assigneeId" defaultValue={issue.assigneeId ?? 0} aria-label={t('المسؤول', 'Assignee')}><option value={0}>{t('غير مسند', 'Unassigned')}</option>{assignable.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              </ActionForm>
            </section>
          )}
          {manage && !closed && (
            <section className="card">
              <h2>{t('الشمول وجهة الإصلاح', 'Coverage & repair')}</h2>
              <ActionForm action={issueDetailsAction} submit={t('حفظ', 'Save')} submitClass="btn small">
                <input type="hidden" name="id" value={id} />
                <div className="stack">
                  <select name="coverage" defaultValue={issue.coverage} aria-label={t('الشمول', 'Coverage')}>{Object.keys(COVERAGE).map((k) => <option key={k} value={k}>{lbl(COVERAGE, k, locale)}</option>)}</select>
                  <input name="repairParty" defaultValue={issue.repairParty ?? ''} placeholder={t('جهة الإصلاح', 'Repair party')} aria-label={t('جهة الإصلاح', 'Repair party')} />
                  <label className="field"><span className="small">{t('الموعد المتوقع', 'Expected date')}</span><input type="date" name="expectedAt" defaultValue={issue.expectedAt ?? ''} /></label>
                </div>
              </ActionForm>
            </section>
          )}
          <section className="card">
            <h2>{t('العقد والخدمات', 'Contract & services')}</h2>
            {contract ? (<>
              <p className="small" style={{ marginTop: 0 }}><Link href={`/contracts/${contract.id}`}>{contract.number}</Link> · <bdi>{contract.office.name}</bdi></p>
              <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>{contract.services.map((s) => <li key={s.id}>{lbl(SERVICE, s.type, locale)}{s.terms && <span className="muted"> — {s.terms}</span>}</li>)}</ul>
            </>) : <p className="muted small">{issue.vehicle.ownership === 'OWNED' ? t('سيارة مملوكة: لا عقد.', 'Owned vehicle: no contract.') : t('لا يوجد عقد ساري.', 'No active contract.')}</p>}
          </section>
        </aside>
      </div>
    </>
  );
}
