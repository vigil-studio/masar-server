import { idOf } from '@/lib/paging';
import { arDays, enDays } from '@/lib/text';
import { canSeeRent } from '@/lib/perms';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { todayRiyadh, monthRange, daysInclusive } from '@/lib/time';
import { PRICING, KM_SCOPE, SERVICE, EXP_STATUS, lbl } from '@/lib/labels';
import { Badge, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Attachments } from '@/components/Attachments';
import { prepareRentAction } from '@/app/actions/expenses';
import { archiveContractAction } from '@/app/actions/contracts';

export default async function ContractPage({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('contracts.view')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const c = await prisma.contract.findFirst({ where: { id: idOf((await params).id), companyId: cid }, include: { office: true, vehicles: { include: { vehicle: true } }, services: true } });
  if (!c) notFound();
  const N = nf(locale);
  const today = todayRiyadh();
  const left = daysInclusive(today, c.endDate) - 1;
  const canCost = ctx.perms.has('costs.view');
  const rents = canCost ? await prisma.expense.findMany({ where: { contractId: c.id }, include: { vehicle: true }, orderBy: [{ serviceStart: 'desc' }] }) : [];
  const m = monthRange(today);
  return (
    <>
      <Head
        title={t(`العقد ${c.number}`, `Contract ${c.number}`)} crumbs={[{ href: '/contracts', label: t('العقود', 'Contracts') }]}
        sub={<><bdi>{c.office.name}</bdi> · {fmtDay(c.startDate, locale)} – {fmtDay(c.endDate, locale)} {left >= 0 && left <= c.alertDays && <Badge tone="hot">{left === 0 ? t('ينتهي اليوم', 'Ends today') : t(`ينتهي خلال ${arDays(left, true)}`, `Ends in ${enDays(left)}`)}</Badge>}{c.archived && <Badge tone="info">{t('مؤرشف', 'Archived')}</Badge>}</>}
        actions={ctx.perms.has('contracts.manage') && <Link className="btn" href={`/contracts/${c.id}/edit`}>{t('تعديل', 'Edit')}</Link>}
      />
      {!c.pricingConfirmed && <div className="notice warn">{c.pricingNote ?? t('أساس التسعير يحتاج تأكيدًا من الجهة.', 'Pricing basis needs confirmation.')}</div>}
      <div className="grid g2">
        <section className="card">
          <h2>{t('بيانات العقد', 'Contract details')}</h2>
          <dl className="dl">
            <dt>{t('المكتب', 'Office')}</dt><dd>{c.office.name}<div className="small muted">{c.office.contact} <span className="ltr">{c.office.phone}</span> <span className="ltr">{c.office.email}</span></div></dd>
            <dt>{t('أساس التسعير', 'Pricing basis')}</dt><dd>{lbl(PRICING, c.pricingBasis, locale)}</dd>
            <dt>{t('حد الكيلومترات', 'Km limit')}</dt><dd>{c.kmLimit ? `${N.format(c.kmLimit)} ${t('كم', 'km')} · ${lbl(KM_SCOPE, c.kmLimitScope, locale)}` : t('لا يوجد', 'None')}</dd>
            <dt>{t('التنبيه قبل الانتهاء', 'Alert before end')}</dt><dd>{c.alertDays} {t('يوم', 'days')}</dd>
            {c.notes && <><dt>{t('ملاحظات', 'Notes')}</dt><dd>{c.notes}</dd></>}
          </dl>
        </section>
        <section className="card">
          <h2>{t('الخدمات المشمولة', 'Included services')}</h2>
          {c.services.length === 0 ? <p className="muted small">{t('لا توجد خدمات مسجلة.', 'No services recorded.')}</p> : <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>{c.services.map((s) => <li key={s.id}><b>{lbl(SERVICE, s.type, locale)}</b>{s.terms && <span className="muted"> — {s.terms}</span>}</li>)}</ul>}
          {c.services.some((s) => s.type === 'REPLACEMENT') && <p className="tiny muted">{t('إدارة السيارات البديلة مؤجلة في هذه النسخة؛ الشمول مسجّل فقط.', 'Replacement vehicle management is deferred; coverage is recorded only.')}</p>}
        </section>
      </div>
      <section className="card flush mt">
        <h2>{t('السيارات في العقد', 'Vehicles on this contract')}</h2>
        <div className="table-wrap"><table>
          <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th className="num">{t('الإيجار', 'Rent')}</th><th className="num">{t('عداد البداية', 'Start odometer')}</th></tr></thead>
          <tbody>{c.vehicles.map((v) => <tr key={v.id}><td><Link href={`/vehicles/${v.vehicleId}`}><VCode code={v.vehicle.code} plate={v.vehicle.plate} /></Link></td><td className="num">{canSeeRent(ctx.perms) ? <>{fmtSar(v.rentAmount, locale)} <span className="muted tiny">/ {lbl(PRICING, c.pricingBasis, locale)}</span></> : <span className="muted" title={t('يحتاج صلاحية عرض المبالغ', 'Needs the “view amounts” permission')}>—</span>}</td><td className="num">{v.startOdometer?.toLocaleString('en-US') ?? '—'}</td></tr>)}</tbody>
        </table></div>
      </section>
      {canCost && (
        <div className="grid g-side mt">
          <section className="card flush">
            <h2>{t('سجلات الإيجار', 'Rent records')}</h2>
            <div className="table-wrap"><table>
              <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('فترة الخدمة', 'Service period')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
              <tbody>{rents.map((e) => <tr key={e.id}><td><VCode code={e.vehicle?.code ?? '—'} /></td><td className="small"><Link href={`/expenses/${e.id}`}>{fmtDay(e.serviceStart, locale)} – {fmtDay(e.serviceEnd, locale)}</Link></td><td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td><td className="num">{fmtSar(e.total, locale)}</td></tr>)}</tbody>
            </table></div>
          </section>
          {ctx.perms.has('expenses.create') && !c.archived && (
            <section className="card">
              <h2>{t('إعداد سجل إيجار', 'Prepare a rent record')}</h2>
              <p className="tiny muted">{t('يُعدّ بمبلغ وفترة خدمة محددين، ولا يُحسب قبل اعتماد المالك. لا توجد قاعدة تلقائية لحساب جزء من الشهر.', 'Uses a stated amount and service period, and does not count before owner approval. No automatic rule for partial months.')}</p>
              <ActionForm action={prepareRentAction} submit={t('إعداد وإرسال للاعتماد', 'Prepare and send for approval')}>
                <input type="hidden" name="contractId" value={c.id} />
                <div className="stack">
                  <select name="vehicleId" required defaultValue="" aria-label={t('السيارة', 'Vehicle')}><option value="" disabled>{t('السيارة', 'Vehicle')}</option>{c.vehicles.map((v) => <option key={v.vehicleId} value={v.vehicleId}>{v.vehicle.code} — {fmtSar(v.rentAmount, locale)}</option>)}</select>
                  <div className="row"><label className="field" style={{ flex: 1 }}><span className="small">{t('من', 'From')}</span><input type="date" name="serviceStart" defaultValue={m.from} required /></label><label className="field" style={{ flex: 1 }}><span className="small">{t('إلى', 'To')}</span><input type="date" name="serviceEnd" defaultValue={m.to} required /></label></div>
                  <input name="amount" inputMode="decimal" placeholder={t('المبلغ شامل الضريبة', 'Amount incl. VAT')} aria-label={t('المبلغ', 'Amount')} required />
                  <label className="field"><span className="small">{t('تاريخ المستند', 'Document date')}</span><input type="date" name="docDate" defaultValue={today} /></label>
                  <input name="note" placeholder={t('ملاحظة', 'Note')} aria-label={t('ملاحظة', 'Note')} />
                </div>
              </ActionForm>
            </section>
          )}
        </div>
      )}
      <div className="grid g2 mt">
        <section className="card"><h2>{t('المرفقات', 'Attachments')}</h2><Attachments ctx={ctx} entity="contract" entityId={c.id} canUpload={ctx.perms.has('contracts.manage')} t={t} /></section>
        {ctx.perms.has('contracts.manage') && (
          <section className="card">
            <h2>{c.archived ? t('إعادة من الأرشيف', 'Restore') : t('أرشفة العقد', 'Archive contract')}</h2>
            <p className="small muted">{t('لا يُحذف العقد؛ تبقى سجلاته وتاريخه.', 'The contract is never deleted; its records remain.')}</p>
            <ActionForm action={archiveContractAction} submit={c.archived ? t('إعادة', 'Restore') : t('أرشفة', 'Archive')} submitClass="btn danger">
              <input type="hidden" name="id" value={c.id} /><input type="hidden" name="archive" value={c.archived ? '0' : '1'} /><input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} required />
            </ActionForm>
          </section>
        )}
      </div>
    </>
  );
}
