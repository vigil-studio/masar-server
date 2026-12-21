import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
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
  const sp = await searchParams;
  const cid = ctx.user.companyId;
  const vehicles = await prisma.vehicle.findMany({ where: { companyId: cid, archived: false }, orderBy: { code: 'asc' } });
  const cats = (await prisma.expenseCategory.findMany({ where: { companyId: cid, archived: false } })).filter((c) => c.key !== 'rent' && c.key !== 'fuel');
  const issue = sp.issue ? await prisma.issue.findFirst({ where: { id: Number(sp.issue), companyId: cid }, include: { estimates: { where: { status: 'APPROVED' }, orderBy: { id: 'desc' }, take: 1 } } }) : null;
  const repair = cats.find((c) => c.key === 'repair');
  const today = todayRiyadh();
  return (
    <>
      <Head title={t('تسجيل مصروف', 'Record expense')} crumbs={[{ href: '/expenses', label: t('المصاريف', 'Expenses') }]} sub={t('كل مصروف يحتاج اعتماد المالك قبل دخوله في التكلفة.', 'Every expense needs owner approval before it counts.')} />
      <div className="notice info small" style={{ marginBottom: 14 }}>{t('الإيجار يُعدّ من صفحة العقد، والوقود يأتي من مزوّد الوقود. فاتورة الإصلاح ترتبط ببلاغ له تقدير معتمد.', 'Rent is prepared from the contract page; fuel comes from the fuel provider. A repair invoice is linked to an issue with an approved estimate.')}</div>
      {issue && <div className="notice warn small" style={{ marginBottom: 14 }}>{t(`فاتورة للبلاغ #${issue.number}. التقدير المعتمد: ${issue.estimates[0] ? fmtSar(issue.estimates[0].amount, 'ar') : 'لا يوجد'}. إذا تجاوزت الفاتورة التقدير تحتاج موافقة صريحة جديدة.`, `Invoice for issue #${issue.number}. Approved estimate: ${issue.estimates[0] ? fmtSar(issue.estimates[0].amount, 'en') : 'none'}. If it exceeds the estimate, it needs new explicit approval.`)}</div>}
      <ActionForm action={createExpenseAction} submit={t('حفظ وإرسال للاعتماد', 'Save and send for approval')} className="card">
        {issue && <input type="hidden" name="issueId" value={issue.id} />}
        <div className="form-grid">
          <label className="field full"><span>{t('النوع', 'Type')}</span>
            <select name="categoryId" defaultValue={issue ? repair?.id : ''} required>
              <option value="" disabled>{t('اختر', 'Choose')}</option>
              {cats.map((c) => <option key={c.id} value={c.id}>{locale === 'ar' ? c.nameAr : c.nameEn}</option>)}
            </select>
          </label>
          <ExpenseFields t={t} vehicles={vehicles} d={{ vehicleId: issue?.vehicleId, docDate: today, serviceStart: today, description: issue ? `${t('فاتورة إصلاح — بلاغ', 'Repair invoice — issue')} #${issue.number}` : '' }} />
          <label className="field full"><span>{t('المستند (فاتورة أو إيصال)', 'Document (invoice or receipt)')}</span><input type="file" name="doc" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          <label className="field full"><span>{t('إذا لا يوجد مستند: اكتب السبب', 'If there is no document: state the reason')}</span><input name="docException" maxLength={200} /></label>
        </div>
      </ActionForm>
    </>
  );
}
