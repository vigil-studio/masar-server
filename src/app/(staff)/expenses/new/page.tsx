import { flat, idOf } from '@/lib/paging';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { todayRiyadh } from '@/lib/time';
import { fmtSar } from '@/lib/money';
import { Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { ExpenseFields } from '@/components/ExpenseFields';
import { createExpenseAction } from '@/app/actions/expenses';

export default async function NewExpense({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('expenses.create')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false } })).sort(byCode);
  const cats = (await prisma.expenseCategory.findMany({ where: { companyId: cid, archived: false } })).filter((c) => c.key !== 'rent' && c.key !== 'fuel');
  const issue = idOf(sp.issue) ? await prisma.issue.findFirst({ where: { id: idOf(sp.issue), companyId: cid }, include: { estimates: { where: { status: 'APPROVED' }, orderBy: { id: 'desc' }, take: 1 } } }) : null;
  const accident = !issue && ctx.perms.has('accidents.view') && Number(sp.accident) > 0 ? await prisma.accident.findFirst({ where: { id: Number(sp.accident), companyId: cid, status: { not: 'CLOSED' } }, include: { vehicle: true } }) : null;
  const seeCost = ctx.perms.has('costs.view'); // كما في صفحة البلاغ
  const repair = cats.find((c) => c.key === 'repair');
  const today = todayRiyadh();
  return (
    <>
      <Head title={t('تسجيل مصروف', 'Record expense')} crumbs={[{ href: '/expenses', label: t('المصاريف', 'Expenses') }]} sub={t('كل مصروف يحتاج اعتماد المالك قبل دخوله في التكلفة.', 'Every expense needs owner approval before it counts.')} />
      <div className="notice">{t('الإيجار يُعدّ من صفحة العقد، والوقود يأتي من مزوّد الوقود. فاتورة الإصلاح ترتبط ببلاغ له تقدير معتمد.', 'Rent is prepared from the contract page; fuel comes from the fuel provider. A repair invoice is linked to an issue with an approved estimate.')}</div>
      {issue && <div className="notice warn">{t(`فاتورة للبلاغ #${issue.number}. التقدير المعتمد: ${issue.estimates[0] ? (seeCost ? fmtSar(issue.estimates[0].amount, 'ar') : 'موجود') : 'لا يوجد'}. إذا تجاوزت الفاتورة التقدير تحتاج موافقة صريحة جديدة.`, `Invoice for issue #${issue.number}. Approved estimate: ${issue.estimates[0] ? (seeCost ? fmtSar(issue.estimates[0].amount, 'en') : 'on record') : 'none'}. If it exceeds the estimate, it needs new explicit approval.`)}</div>}
      {accident && <div className="notice">{t(`مصروف على الحادث #${accident.number} للسيارة ${accident.vehicle.code} (مثل السحب). فاتورة الإصلاح تُسجّل من بلاغ الإصلاح حتى لا تُحسب مرتين.`, `Expense for accident #${accident.number}, vehicle ${accident.vehicle.code} (e.g. towing). Record the repair invoice from the repair issue so it is not counted twice.`)}</div>}
      <ActionForm action={createExpenseAction} submit={t('حفظ وإرسال للاعتماد', 'Save and send for approval')} className="card">
        {issue && <input type="hidden" name="issueId" value={issue.id} />}
        {accident && <input type="hidden" name="accidentId" value={accident.id} />}
        <div className="form-grid">
          <label className="field full"><span>{t('النوع', 'Type')}</span>
            <select name="categoryId" defaultValue={issue ? repair?.id : ''} required>
              <option value="" disabled>{t('اختر', 'Choose')}</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{locale === 'ar' ? c.nameAr : c.nameEn}</option>)}
            </select>
          </label>
          <ExpenseFields t={t} vehicles={vehicles} d={{ vehicleId: issue?.vehicleId ?? accident?.vehicleId, docDate: today, serviceStart: today, description: issue ? `${t('فاتورة إصلاح — بلاغ', 'Repair invoice — issue')} #${issue.number}` : '' }} />
          <label className="field full"><span>{t('المستند (فاتورة أو إيصال)', 'Document (invoice or receipt)')}</span><input type="file" name="doc" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          <label className="field full"><span>{t('إذا لا يوجد مستند: اكتب السبب', 'If there is no document: state the reason')}</span><input name="docException" maxLength={200} /></label>
        </div>
      </ActionForm>
    </>
  );
}
