import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { EXP_STATUS, lbl } from '@/lib/labels';
import { activeFuelAdapter, futureProviderAdapter } from '@/server/fuel';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { Period } from '@/components/Period';
import { ActionForm } from '@/components/ActionForm';
import { syncFuelAction } from '@/app/actions/admin';

export default async function Fuel({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('fuel.view')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const ds = await prisma.dataSource.findUnique({ where: { companyId_key: { companyId: cid, key: 'fuel' } } });
  const adapter = activeFuelAdapter();
  const canCost = ctx.perms.has('costs.view');
  const rows = await prisma.expense.findMany({ where: { companyId: cid, source: 'FUEL_PROVIDER', serviceStart: { gte: from, lte: to } }, include: { vehicle: true }, orderBy: [{ serviceStart: 'desc' }, { id: 'desc' }], take: 300 });
  return (
    <>
      <Head title={t('الوقود', 'Fuel')} sub={t('مصدر بيانات الوقود: ربط مباشر مع مزوّد عبر API فقط، بلا إدخال يدوي.', 'Fuel data comes from a direct provider API only, with no manual entry.')} />
      <div className="notice warn" style={{ marginBottom: 14 }}>
        <b>{t('مزوّد تجريبي — بيانات وهمية.', 'Demo provider — synthetic data.')}</b> {t('الربط الفعلي مع مزوّد الوقود غير مفعّل، ويحتاج توثيق API رسميًا وصلاحية وصول من حساب الجهة. لا يوجد ربط فعلي مع أي مزوّد حالي.', 'The real fuel-provider integration is not connected; it needs official API documentation and access granted from the client account. No real provider is connected.')}
      </div>
      <div className="grid g2">
        <section className="card">
          <h2>{t('حالة المصدر', 'Source status')}</h2>
          <dl className="dl">
            <dt>{t('المزوّد النشط', 'Active provider')}</dt><dd>{locale === 'ar' ? adapter.nameAr : adapter.nameEn} <Badge tone="hot">{t('تجريبي', 'Demo')}</Badge></dd>
            <dt>{t('المزوّد المستقبلي', 'Future provider')}</dt><dd>{locale === 'ar' ? futureProviderAdapter.nameAr : futureProviderAdapter.nameEn} <Badge tone="info">{t('الربط غير مفعّل', 'Not connected')}</Badge></dd>
            <dt>{t('آخر جلب', 'Last fetch')}</dt><dd>{ds?.lastSyncAt ? fmtTime(ds.lastSyncAt, locale) : t('لم يتم', 'Never')}</dd>
          </dl>
          {ctx.perms.has('fuel.sync') && (
            <ActionForm action={syncFuelAction} submit={t('جلب السجلات الآن', 'Fetch records now')} pending={t('جارٍ الجلب…', 'Fetching…')}>
              <p className="tiny muted" style={{ margin: 0 }}>{t('إعادة الجلب لا تكرر السجلات: كل عملية لها رقم مرجعي فريد. كل سجل جديد ينتظر اعتماد المالك.', 'Re-fetching never duplicates records: each transaction has a unique reference. New records await owner approval.')}</p>
            </ActionForm>
          )}
        </section>
        <section className="card">
          <h2>{t('كيف يعمل الربط', 'How the integration works')}</h2>
          <ol className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
            <li>{t('المزوّد يُعرّف عبر واجهة برمجية موحّدة داخل المنصة (Adapter).', 'The provider plugs in through a single adapter interface.')}</li>
            <li>{t('العملية تُطابق بالسيارة عبر اللوحة، وتُحفظ بالمبلغ والضريبة.', 'Transactions match vehicles by plate and are stored with amount and VAT.')}</li>
            <li>{t('لا تدخل التكلفة قبل اعتماد المالك.', 'They do not count before owner approval.')}</li>
            <li>{t('التفعيل الفعلي يحتاج: توثيق API، ومفتاح وصول يُحفظ في متغيرات البيئة على الخادم.', 'Going live needs API documentation and an access key stored in server environment variables.')}</li>
          </ol>
        </section>
      </div>
      <div className="row between mt" style={{ marginBottom: 12 }}>
        <h2 style={{ margin: 0 }}>{t('سجلات الوقود', 'Fuel records')}</h2>
        <Period path="/fuel" from={from} to={to} t={t} />
      </div>
      <section className="card flush">
        {rows.length === 0 ? <Empty title={t('لا توجد سجلات وقود في هذه الفترة', 'No fuel records in this period')} /> : <div className="table-wrap"><table>
          <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('اليوم', 'Day')}</th><th>{t('الوصف', 'Description')}</th><th className="hide-m">{t('المرجع', 'Reference')}</th><th>{t('الحالة', 'Status')}</th>{canCost && <th className="num">{t('المبلغ', 'Amount')}</th>}</tr></thead>
          <tbody>{rows.map((e) => (
            <tr key={e.id}>
              <td><VCode code={e.vehicle?.code ?? '—'} /></td>
              <td className="small">{fmtDay(e.serviceStart, locale)}</td>
              <td className="small">{canCost ? <Link href={`/expenses/${e.id}`}>{e.description}</Link> : e.description}</td>
              <td className="tiny muted ltr hide-m">{e.sourceRef}</td>
              <td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge></td>
              {canCost && <td className="num">{fmtSar(e.total, locale)}</td>}
            </tr>))}</tbody>
        </table></div>}
      </section>
    </>
  );
}
