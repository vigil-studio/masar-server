import { idOf } from '@/lib/paging';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { effectivePerms } from '@/lib/perms';
import { toRiyadhLocalInput } from '@/lib/time';
import { ACCIDENT_STATUS, EXP_STATUS, ISSUE_TYPE, STAGE_KIND_TONE, lbl } from '@/lib/labels';
import { NotFoundError } from '@/lib/errors';
import { ACCIDENT_STATUSES, accidentExpenses, getAccidentForCtx, sumExpenses } from '@/server/accidents';
import { ISSUE_TYPES } from '@/server/issues';
import { Badge, Change, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Attachments } from '@/components/Attachments';
import { accidentNoteAction, accidentStatusAction, assignAccidentAction, repairIssueAction, updateAccidentAction } from '@/app/actions/fleet';

export default async function AccidentPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const id = idOf((await params).id);
  let a;
  try { a = await getAccidentForCtx(ctx, Number.isInteger(id) ? id : -1); } catch (e) { if (e instanceof NotFoundError) notFound(); throw e; }
  const cid = ctx.user.companyId;
  const manage = ctx.perms.has('accidents.manage'), closed = a.status === 'CLOSED', canCost = ctx.perms.has('costs.view');
  const [events, staff, expenses] = await Promise.all([
    prisma.accidentEvent.findMany({ where: { accidentId: id }, orderBy: [{ at: 'asc' }, { id: 'asc' }] }),
    prisma.user.findMany({ where: { companyId: cid, active: true, role: { kind: { not: 'DRIVER' } } }, include: { role: true } }),
    canCost ? accidentExpenses(cid, [id]) : Promise.resolve([]),
  ]);
  const names = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(events.map((e) => e.byId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const assignable = staff.filter((u) => effectivePerms(u.role.kind, u.role.permissions).has('accidents.manage'));
  const sum = sumExpenses(expenses);
  const openIssue = a.issues.find((i) => ['OPEN', 'WORKING'].includes(i.stage.kind));
  const FIELD: Record<string, string> = { occurredAt: t('الوقت', 'time'), place: t('المكان', 'place'), description: t('الوصف', 'description'), externalRef: t('المرجع الخارجي', 'external reference'), externalBy: t('الجهة المصدرة', 'issuer'), custodyId: t('العهدة', 'custody'), driverId: t('المندوب', 'driver') };
  const st = (v: string | null) => (v ? lbl(ACCIDENT_STATUS, v, locale) : '—');
  const line = (e: (typeof events)[number]) => {
    switch (e.kind) {
      case 'CREATED': return <b>{t('سُجّل الحادث', 'Accident logged')}</b>;
      case 'STATUS': return <><b>{t('الحالة', 'Status')}</b>: <Change from={st(e.fromVal)} to={st(e.toVal)} locale={locale} /></>;
      case 'ASSIGN': return <><b>{t('المتابعة', 'Follow-up')}</b>: <bdi>{e.toVal ?? t('بلا مسؤول', 'unassigned')}</bdi></>;
      case 'UPDATE': return <><b>{t('تعديل البيانات', 'Details edited')}</b>: {(e.note ?? '').split(',').map((k) => FIELD[k] ?? k).join('، ')}</>;
      case 'FILES': return <b>{t(`أُضيفت مرفقات (${e.toVal})`, `Files added (${e.toVal})`)}</b>;
      case 'ISSUE': return <><b>{t('ارتبط بلاغ إصلاح', 'Repair issue linked')}</b> <Link className="link" href={`/issues/${e.toVal}`}>{e.note ? `#${e.note}` : t('فتح', 'Open')}</Link></>;
      case 'EXPENSE': return canCost ? <><b>{t('سُجّل مصروف', 'Expense recorded')}</b> <Link className="link" href={`/expenses/${e.toVal}`}>{t('فتح', 'Open')}</Link></> : <b>{t('سُجّل مصروف', 'Expense recorded')}</b>;
      default: return <b>{t('ملاحظة', 'Note')}</b>;
    }
  };
  const next = ACCIDENT_STATUSES.filter((s) => s !== 'NEW' && s !== a.status);
  return (
    <>
      <Head title={t(`حادث #${a.number}`, `Accident #${a.number}`)} crumbs={[{ href: '/accidents', label: t('الحوادث', 'Accidents') }]}
        sub={<span className="row"><Link href={`/vehicles/${a.vehicleId}?tab=accidents`}><VCode code={a.vehicle.code} plate={a.vehicle.plate} /></Link> <Badge tone={ACCIDENT_STATUS[a.status].tone}>{lbl(ACCIDENT_STATUS, a.status, locale)}</Badge></span>} />
      {a.unusable && !closed && a.vehicle.opStatus === 'ACTIVE' && <div className="notice bad">{t('أفاد المبلّغ أن السيارة لا تصلح للاستخدام، وحالتها ما زالت «صالحة للتشغيل». قرار تغيير الحالة لك من ملف السيارة.', 'The reporter says the vehicle is unusable, and it is still marked roadworthy. Changing the status is your decision, from the vehicle file.')} <Link href={`/vehicles/${a.vehicleId}?tab=status`}>{t('افتح ملف السيارة', 'Open vehicle')}</Link></div>}
      <div className="grid g-side">
        <div className="stack">
          <section className="card">
            <h2>{t('ماذا حدث', 'What happened')}</h2>
            <p style={{ whiteSpace: 'pre-wrap', marginTop: 0 }}>{a.description}</p>
            <dl className="dl small">
              <dt>{t('وقت الحادث', 'Accident time')}</dt><dd>{fmtTime(a.occurredAt, locale)}</dd>
              <dt>{t('المكان', 'Place')}</dt><dd><bdi>{a.place}</bdi></dd>
              <dt>{t('المندوب وقت الحادث', 'Driver at the time')}</dt><dd>{a.driver ? <><bdi>{a.driver.name}</bdi> <span className="muted ltr">{a.driver.driverCode}</span></> : t('لا عهدة موثقة في هذا الوقت', 'No documented custody at that time')}</dd>
              {a.custody && <><dt>{t('العهدة', 'Custody')}</dt><dd>{t('من', 'From')} {fmtTime(a.custody.startAt, locale)}{a.custody.endAt ? <> {t('إلى', 'to')} {fmtTime(a.custody.endAt, locale)}</> : ` (${t('مفتوحة', 'open')})`}</dd></>}
              <dt>{t('المرجع الخارجي', 'External reference')}</dt><dd>{a.externalRef || a.externalBy ? <><bdi>{a.externalRef ?? '—'}</bdi>{a.externalBy && <> · <bdi>{a.externalBy}</bdi></>}</> : t('غير مسجّل', 'Not recorded')}</dd>
              <dt>{t('المبلّغ', 'Reported by')}</dt><dd><bdi>{a.reporter.name}</bdi> · {fmtTime(a.createdAt, locale)}</dd>
              {closed && <><dt>{t('سبب الإغلاق', 'Closing reason')}</dt><dd><bdi>{a.closeReason}</bdi> · {fmtTime(a.closedAt, locale)}</dd></>}
            </dl>
            {manage && !closed && (
              <details className="mt-s"><summary className="btn small">{t('تعديل البيانات', 'Edit details')}</summary>
                <ActionForm action={updateAccidentAction} submit={t('حفظ', 'Save')} submitClass="btn small primary" className="mt-s">
                  <input type="hidden" name="id" value={id} />
                  <div className="form-grid">
                    <label className="field"><span>{t('تاريخ الحادث ووقته', 'Accident date and time')}</span><input type="datetime-local" name="occurredAt" defaultValue={toRiyadhLocalInput(a.occurredAt)} required /><small className="muted">{t('تغيير الوقت يعيد قراءة العهدة لذلك الوقت.', 'Changing the time re-reads custody for that time.')}</small></label>
                    <label className="field"><span>{t('المكان', 'Place')}</span><input name="place" defaultValue={a.place} required maxLength={300} /></label>
                    <label className="field full"><span>{t('الوصف', 'Description')}</span><textarea name="description" defaultValue={a.description} required maxLength={2000} /></label>
                    <label className="field"><span>{t('رقم التقرير أو المرجع الخارجي', 'External report or reference no.')}</span><input name="externalRef" defaultValue={a.externalRef ?? ''} dir="ltr" /></label>
                    <label className="field"><span>{t('الجهة المصدرة', 'Issued by')}</span><input name="externalBy" defaultValue={a.externalBy ?? ''} /></label>
                  </div>
                </ActionForm>
              </details>
            )}
          </section>
          <section className="card"><h2>{t('الصور والمستندات', 'Photos and documents')}</h2><Attachments ctx={ctx} entity="accident" entityId={id} canUpload={manage && !closed} t={t} /></section>
          <section className="card">
            <h2>{t('سجل الإجراءات', 'Action log')}</h2>
            <ul className="timeline">{events.map((e) => (
              <li key={e.id} className={e.kind === 'CREATED' ? 'hot' : ''}><div>{line(e)}</div>{e.note && ['STATUS', 'NOTE'].includes(e.kind) && <div className="small"><bdi>{e.note}</bdi></div>}<div className="when"><bdi>{names.get(e.byId)}</bdi> · {fmtTime(e.at, locale)}</div></li>
            ))}</ul>
            {manage && !closed && <ActionForm action={accidentNoteAction} submit={t('إضافة ملاحظة', 'Add note')} submitClass="btn small"><input type="hidden" name="id" value={id} /><textarea name="note" required placeholder={t('إجراء تم أو ملاحظة متابعة', 'Action taken or follow-up note')} aria-label={t('ملاحظة', 'Note')} /></ActionForm>}
          </section>
          {canCost && (
            <section className="card" id="costs">
              <h2>{t('التكاليف المرتبطة', 'Linked costs')}</h2>
              {expenses.length === 0 ? <p className="muted small">{t('لا مصاريف مرتبطة. الحادث لا يضيف تكلفة بنفسه.', 'No linked expenses. The accident itself adds no cost.')}</p> : (<>
                <div className="table-wrap"><table><thead><tr><th>{t('المصروف', 'Expense')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
                  <tbody>{expenses.map((e) => <tr key={e.id}><td><Link className="link" href={`/expenses/${e.id}`}>{e.description}</Link><div className="tiny muted">{e.issue ? <Link href={`/issues/${e.issue.id}`}>{t('بلاغ الإصلاح', 'Repair issue')} #{e.issue.number}</Link> : t('الحادث مباشرة', 'Accident directly')}</div></td><td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td><td className="num">{fmtSar(e.total, locale)}</td></tr>)}</tbody>
                  <tfoot><tr><td colSpan={2} className="strong">{t('المعتمد', 'Approved')}</td><td className="num strong" data-testid="accident-cost">{fmtSar(sum.approved, locale)}</td></tr>{sum.pending > 0 && <tr><td colSpan={2}>{t('بانتظار الاعتماد (غير محسوب)', 'Pending (not counted)')}</td><td className="num">{fmtSar(sum.pending, locale)}</td></tr>}</tfoot></table></div>
                <p className="tiny muted">{t('كل مصروف يُحسب مرة واحدة في تكلفة السيارة، وهذا المجموع عرض له من زاوية الحادث.', 'Each expense counts once in the vehicle cost; this total only shows it from the accident side.')}</p>
              </>)}
              {ctx.perms.has('expenses.create') && !closed && <Link className="btn small mt-s" href={`/expenses/new?accident=${id}`}>{t('تسجيل مصروف على الحادث', 'Record an expense for this accident')}</Link>}
            </section>
          )}
        </div>
        <aside className="stack">
          {manage && (
            <section className="card"><h2>{t('الحالة', 'Status')}</h2>
              <ActionForm action={accidentStatusAction} submit={t('تحديث', 'Update')} submitClass="btn small primary" key={a.status}>
                <input type="hidden" name="id" value={id} />
                <div className="stack">
                  <select name="status" defaultValue={ACCIDENT_STATUSES[ACCIDENT_STATUSES.indexOf(a.status as (typeof ACCIDENT_STATUSES)[number]) + 1] ?? next[0]} aria-label={t('الحالة الجديدة', 'New status')}>{next.map((s) => <option key={s} value={s}>{closed ? `${t('إعادة فتح:', 'Reopen:')} ` : ''}{lbl(ACCIDENT_STATUS, s, locale)}</option>)}</select>
                  <textarea name="note" placeholder={closed ? t('سبب إعادة الفتح (مطلوب)', 'Reason for reopening (required)') : t('ملاحظة (مطلوبة عند الإغلاق)', 'Note (required to close)')} aria-label={t('السبب أو الملاحظة', 'Reason or note')} />
                </div>
              </ActionForm></section>
          )}
          <section className="card"><h2>{t('مسؤول المتابعة', 'Follow-up by')}</h2>
            {manage && !closed ? (
              <ActionForm action={assignAccidentAction} submit={t('إسناد', 'Assign')} submitClass="btn small"><input type="hidden" name="id" value={id} />
                <select name="assigneeId" defaultValue={a.assigneeId ?? 0} aria-label={t('المسؤول', 'Assignee')}><option value={0}>{t('غير مسند', 'Unassigned')}</option>{assignable.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select>
              </ActionForm>
            ) : <p className="small">{a.assignee?.name ?? t('غير مسند', 'Unassigned')}</p>}
          </section>
          <section className="card"><h2>{t('الإصلاح', 'Repair')}</h2>
            {a.issues.map((i) => <p key={i.id} className="small" style={{ marginTop: 0 }}><Link className="link" href={`/issues/${i.id}`}>{t('بلاغ', 'Issue')} #{i.number}</Link> · {lbl(ISSUE_TYPE, i.type, locale)} <Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></p>)}
            {!openIssue && (manage && ctx.perms.has('issues.manage') && !closed ? (
              <details><summary className="btn small">{t('إنشاء بلاغ إصلاح مرتبط', 'Create linked repair issue')}</summary>
                <ActionForm action={repairIssueAction} submit={t('إنشاء البلاغ', 'Create issue')} submitClass="btn small primary" className="mt-s"><input type="hidden" name="id" value={id} />
                  <div className="stack">
                    <select name="type" defaultValue="DAMAGE" aria-label={t('نوع الإصلاح', 'Repair type')}>{ISSUE_TYPES.map((k) => <option key={k} value={k}>{lbl(ISSUE_TYPE, k, locale)}</option>)}</select>
                    <textarea name="description" required minLength={5} placeholder={t('المطلوب إصلاحه', 'What needs repair')} aria-label={t('المطلوب إصلاحه', 'What needs repair')} />
                    <p className="tiny muted" style={{ margin: 0 }}>{t('الصور والمستندات تبقى في الحادث ولا تُنسخ.', 'Photos and documents stay with the accident and are not copied.')}</p>
                  </div></ActionForm></details>
            ) : a.issues.length === 0 && <p className="small muted">{t('لا بلاغ إصلاح مرتبط.', 'No linked repair issue.')}</p>)}
          </section>
        </aside>
      </div>
    </>
  );
}
