import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { fmtSar } from '@/lib/money';
import { parsePeriod, todayRiyadh } from '@/lib/time';
import { EXP_STATUS, SETTLE_KIND, SOURCE, lbl } from '@/lib/labels';
import { Badge, Empty, Head, Tabs, VCode } from '@/components/ui';
import { Period } from '@/components/Period';
import { AutoSelect } from '@/components/AutoSelect';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { ActionForm } from '@/components/ActionForm';
import { createSettlementAction, voidSettlementAction } from '@/app/actions/expenses';

export default async function Expenses({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('costs.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const tab = sp.tab === 'settlements' ? 'settlements' : 'expenses';
  const status = sp.status ?? '';
  const vehicle = Number(sp.vehicle) || 0;
  const category = Number(sp.category) || 0;
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid } })).sort(byCode);
  const cats = await prisma.expenseCategory.findMany({ where: { companyId: cid } });
  const base = { from, to, tab };
  const q = (o: Record<string, string>) => `/expenses?${new URLSearchParams({ ...base, ...(status ? { status } : {}), ...(vehicle ? { vehicle: String(vehicle) } : {}), ...(category ? { category: String(category) } : {}), ...o })}`;
  return (
    <>
      <Head title={t('المصاريف والتسويات', 'Expenses & settlements')} sub={t('حسب فترة الخدمة. المعتمد فقط يدخل التكلفة.', 'By service period. Only approved items count.')} actions={ctx.perms.has('expenses.create') && <Link className="btn primary small" href="/expenses/new">{t('تسجيل مصروف', 'Record expense')}</Link>} />
      <Tabs items={[{ href: q({ tab: 'expenses' }), label: t('المصاريف', 'Expenses'), current: tab === 'expenses' }, { href: q({ tab: 'settlements' }), label: t('التسويات (خصومات واستردادات)', 'Settlements (discounts & refunds)'), current: tab === 'settlements' }]} />
      <div className="toolbar">
        <Period path="/expenses" from={from} to={to} t={t} extra={{ tab, ...(status ? { status } : {}), ...(vehicle ? { vehicle: String(vehicle) } : {}), ...(category ? { category: String(category) } : {}) }} />
        {tab === 'expenses' && (
          <form method="get">
            <input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} /><input type="hidden" name="tab" value={tab} />
            <AutoSelect name="status" defaultValue={status} aria-label={t('الحالة', 'Status')}><option value="">{t('كل الحالات', 'All statuses')}</option>{Object.keys(EXP_STATUS).map((k) => <option key={k} value={k}>{lbl(EXP_STATUS, k, locale)}</option>)}</AutoSelect>
            <AutoSelect name="vehicle" defaultValue={vehicle || ''} aria-label={t('السيارة', 'Vehicle')}><option value="">{t('كل السيارات', 'All vehicles')}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.code}</option>)}</AutoSelect>
            <AutoSelect name="category" defaultValue={category || ''} aria-label={t('النوع', 'Type')}><option value="">{t('كل الأنواع', 'All types')}</option>{cats.map((c) => <option key={c.id} value={c.id}>{locale === 'ar' ? c.nameAr : c.nameEn}</option>)}</AutoSelect>
            <noscript><button className="btn small">{t('تصفية', 'Filter')}</button></noscript>
          </form>
        )}
      </div>
      {tab === 'expenses' ? <ExpenseList /> : <SettlementList />}
    </>
  );

  async function ExpenseList() {
    const where = { companyId: cid, serviceStart: { lte: to }, serviceEnd: { gte: from }, ...(status ? { status } : {}), ...(category ? { categoryId: category } : {}), ...(vehicle ? { OR: [{ vehicleId: vehicle }, { allocations: { some: { vehicleId: vehicle } } }] } : {}) };
    const pg = paging(sp, await prisma.expense.count({ where }), 60);
    const list = await prisma.expense.findMany({
      where,
      include: { category: true, vehicle: true, allocations: { include: { vehicle: true } } }, orderBy: [{ serviceStart: 'desc' }, { id: 'desc' }], skip: pg.skip, take: pg.take,
    });
    if (!list.length) return <section className="card"><Empty title={t('لا توجد مصاريف في هذه الفترة', 'No expenses in this period')} /></section>;
    return (<>
      <section className="card flush"><div className="table-wrap"><table className="m-rows">
        <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('النوع', 'Type')}</th><th>{t('الوصف', 'Description')}</th><th>{t('فترة الخدمة', 'Service period')}</th><th className="hide-m">{t('المستند', 'Document')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('الإجمالي', 'Total')}</th></tr></thead>
        <tbody>{list.map((e) => (
          <tr key={e.id}>
            <td className="m-a">{e.vehicle ? <VCode code={e.vehicle.code} /> : <span className="small">{t('مشترك', 'Shared')}: {e.allocations.map((a) => a.vehicle.code).join('، ')}</span>}</td>
            <td className="m-b">{locale === 'ar' ? e.category.nameAr : e.category.nameEn}</td>
            <td className="m-c"><Link className="rowlink" href={`/expenses/${e.id}`}>{e.description}</Link>{e.overrun && e.status === 'PENDING' && <div><Badge tone="hot">{t('أعلى من التقدير', 'Above estimate')}</Badge></div>}</td>
            <td className="small nowrap m-d">{fmtDay(e.serviceStart, locale)}{e.serviceEnd !== e.serviceStart && <> – {fmtDay(e.serviceEnd, locale)}</>}</td>
            <td className="small hide-m">{e.docAttachmentId != null ? t('مرفق', 'Attached') : <span className="muted">{t('بلا مستند', 'No document')}</span>}<div className="muted nowrap">{lbl(SOURCE, e.source, locale)}</div></td>
            <td className="m-e"><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td>
            <td className="num m-amt">{fmtSar(e.total, locale)}</td>
          </tr>))}</tbody></table></div></section>
      <Pager p={pg} path="/expenses" sp={sp} t={t} />
    </>);
  }

  async function SettlementList() {
    const list = await prisma.settlement.findMany({ where: { companyId: cid, serviceStart: { lte: to }, serviceEnd: { gte: from } }, include: { vehicle: true }, orderBy: { serviceStart: 'desc' } });
    return (
      <div className="grid g-side">
        <section className="card flush">
          {list.length === 0 ? <Empty title={t('لا توجد تسويات في هذه الفترة', 'No settlements in this period')} /> : <div className="table-wrap"><table>
            <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('النوع', 'Type')}</th><th>{t('المصدر والسبب', 'Source & reason')}</th><th>{t('الفترة', 'Period')}</th><th>{t('الحالة', 'Status')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
            <tbody>{list.map((s) => <tr key={s.id}><td><VCode code={s.vehicle.code} /></td><td>{lbl(SETTLE_KIND, s.kind, locale)}</td><td className="small">{s.source} — {s.reason}</td><td className="small nowrap">{fmtDay(s.serviceStart, locale)} – {fmtDay(s.serviceEnd, locale)}</td><td><Badge tone={EXP_STATUS[s.status]?.tone}>{lbl(EXP_STATUS, s.status, locale)}</Badge>{s.decisionNote && <div className="tiny muted">{s.decisionNote}</div>}{s.status === 'APPROVED' && ctx.perms.has('expenses.return') && (
              <details><summary className="link small">{t('إلغاء التسوية', 'Void')}</summary>
                <ActionForm action={voidSettlementAction} submit={t('تأكيد الإلغاء', 'Confirm')} submitClass="btn danger small">
                  <input type="hidden" name="id" value={s.id} /><input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} maxLength={500} required />
                </ActionForm>
              </details>)}</td><td className="num">− {fmtSar(s.amount, locale)}</td></tr>)}</tbody>
          </table></div>}
        </section>
        {ctx.perms.has('expenses.create') && (
          <section className="card">
            <h2>{t('تسجيل تسوية', 'Record a settlement')}</h2>
            <p className="tiny muted">{t('تُخصم من التكلفة بعد اعتماد المالك، ولا تعدّل المصروف الأصلي.', 'Deducted after owner approval; the original expense is never changed.')}</p>
            <ActionForm action={createSettlementAction} submit={t('حفظ', 'Save')}>
              <div className="stack">
                <select name="vehicleId" required defaultValue="" aria-label={t('السيارة', 'Vehicle')}><option value="" disabled>{t('السيارة', 'Vehicle')}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}</select>
                <select name="kind" aria-label={t('النوع', 'Type')}><option value="DISCOUNT">{t('خصم', 'Discount')}</option><option value="REFUND">{t('استرداد', 'Refund')}</option></select>
                <input name="source" placeholder={t('المصدر (مثل مكتب التأجير)', 'Source (e.g. rental office)')} aria-label={t('المصدر', 'Source')} required />
                <input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} required />
                <div className="row"><input type="date" name="serviceStart" defaultValue={todayRiyadh()} aria-label={t('من', 'From')} required style={{ flex: 1 }} /><input type="date" name="serviceEnd" aria-label={t('إلى', 'To')} style={{ flex: 1 }} /></div>
                <input name="amount" inputMode="decimal" placeholder={t('المبلغ شامل الضريبة', 'Amount incl. VAT')} aria-label={t('المبلغ', 'Amount')} required />
                <input type="file" name="doc" accept="image/jpeg,image/png,image/webp,application/pdf" aria-label={t('مستند', 'Document')} />
              </div>
            </ActionForm>
          </section>
        )}
      </div>
    );
  }
}
