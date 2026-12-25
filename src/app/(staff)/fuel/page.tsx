import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { EXP_STATUS, PROVIDER, lbl } from '@/lib/labels';
import { activeFuelProviders } from '@/server/integrations/runner';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { Period } from '@/components/Period';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { syncFuelAction } from '@/app/actions/admin';

export default async function Fuel({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('fuel.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const { from, to } = parsePeriod(sp);
  const cid = ctx.user.companyId;
  const ds = await prisma.dataSource.findUnique({ where: { companyId_key: { companyId: cid, key: 'fuel' } } });
  const [active, company] = await Promise.all([activeFuelProviders(cid), prisma.company.findUniqueOrThrow({ where: { id: cid }, select: { isDemo: true } })]);
  const canCost = ctx.perms.has('costs.view');
  const where = { companyId: cid, source: 'FUEL_PROVIDER', serviceStart: { gte: from, lte: to } };
  const pg = paging(sp, await prisma.expense.count({ where }), 60);
  const rows = await prisma.expense.findMany({ where, include: { vehicle: true, fuelTx: { select: { provider: true, conflictState: true } } }, orderBy: [{ serviceStart: 'desc' }, { id: 'desc' }], skip: pg.skip, take: pg.take });
  return (
    <>
      <Head title={t('الوقود', 'Fuel')} sub={t('مصدر بيانات الوقود: ربط مباشر مع مزوّد عبر API فقط، بلا إدخال يدوي.', 'Fuel data comes from a direct provider API only, with no manual entry.')} />
      {(company.isDemo || !active.length) && <div className="notice warn">
        <b>{company.isDemo ? t('مزوّد تجريبي — بيانات وهمية.', 'Demo provider — synthetic data.') : t('لا يوجد مزوّد وقود مربوط.', 'No fuel provider is connected.')}</b> {t('الربط الفعلي مع مزوّد الوقود غير مفعّل لهذه الشركة، ويحتاج صلاحية وصول من حسابها لدى المزوّد.', 'No real fuel provider is active for this company; it needs access granted from its provider account.')}{ctx.perms.has('integrations.view') && <> <Link className="link" href="/integrations">{t('ما الذي ينقص؟', 'What is missing?')}</Link></>}
      </div>}
      <div className="grid g2">
        <section className="card">
          <h2>{t('حالة المصدر', 'Source status')}</h2>
          <dl className="dl">
            <dt>{t('المزوّد النشط', 'Active provider')}</dt><dd>{active.length ? active.map((p) => lbl(PROVIDER, p, locale)).join('، ') : t('لا يوجد', 'None')} {company.isDemo && <Badge tone="hot">{t('تجريبي', 'Demo')}</Badge>}</dd>
            <dt>{t('آخر جلب', 'Last fetch')}</dt><dd>{ds?.lastSyncAt ? fmtTime(ds.lastSyncAt, locale) : t('لم يتم', 'Never')}</dd>
          </dl>
          {ctx.perms.has('fuel.sync') && active.length > 0 && (
            <ActionForm action={syncFuelAction} submit={t('جلب السجلات الآن', 'Fetch records now')} pending={t('جارٍ الجلب…', 'Fetching…')}>
              <p className="tiny muted" style={{ margin: 0 }}>{t('إعادة الجلب لا تكرر السجلات: كل عملية لها رقم مرجعي فريد. كل سجل جديد ينتظر اعتماد المالك.', 'Re-fetching never duplicates records: each transaction has a unique reference. New records await owner approval.')}</p>
            </ActionForm>
          )}
        </section>
        <section className="card">
          <h2>{t('كيف يعمل الربط', 'How the integration works')}</h2>
          <ol className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
            <li>{t('المزوّد يُعرّف عبر واجهة برمجية موحّدة داخل المنصة (Adapter).', 'The provider plugs in through a single adapter interface.')}</li>
            <li>{t('كل سيارة تُربط برقمها لدى المزوّد، والعملية غير المطابقة تنتظر الربط.', 'Each vehicle is linked to its provider ID; unmatched transactions wait for mapping.')}</li>
            <li>{t('لا تدخل التكلفة قبل اعتماد المالك.', 'They do not count before owner approval.')}</li>
            <li>{t('التفعيل الفعلي يحتاج صلاحية وصول من المزوّد. يدخلها المالك في صفحة «الربط»، وتُحفظ مشفّرة.', 'Going live needs access granted by the provider. The owner enters it on the Integrations page, where it is stored encrypted.')}</li>
          </ol>
        </section>
      </div>
      <div className="toolbar mt"><h2 className="h-sm" style={{ margin: 0 }}>{t('سجلات الوقود', 'Fuel records')}</h2><Period path="/fuel" from={from} to={to} t={t} /></div>
      <section className="card flush">
        {rows.length === 0 ? <Empty title={t('لا توجد سجلات وقود في هذه الفترة', 'No fuel records in this period')} /> : <div className="table-wrap"><table>
          <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('اليوم', 'Day')}</th><th>{t('الوصف', 'Description')}</th><th className="hide-m">{t('المرجع', 'Reference')}</th><th>{t('الحالة', 'Status')}</th>{canCost && <th className="num">{t('المبلغ', 'Amount')}</th>}</tr></thead>
          <tbody>{rows.map((e) => (
            <tr key={e.id}>
              <td><VCode code={e.vehicle?.code ?? '—'} /></td>
              <td className="small">{fmtDay(e.serviceStart, locale)}</td>
              <td className="small">{canCost ? <Link href={`/expenses/${e.id}`}>{e.description}</Link> : e.description}</td>
              <td className="tiny muted hide-m">{e.fuelTx && <div>{lbl(PROVIDER, e.fuelTx.provider, locale)}</div>}<bdi>{e.sourceRef}</bdi></td>
              <td><Badge tone={EXP_STATUS[e.status].tone}>{lbl(EXP_STATUS, e.status, locale)}</Badge>{e.fuelTx?.conflictState === 'OPEN' && <div className="tiny warn-t">{t('تعارض محتمل', 'Possible conflict')}</div>}</td>
              {canCost && <td className="num">{fmtSar(e.total, locale)}</td>}
            </tr>))}</tbody>
        </table></div>}
      </section>
      <Pager p={pg} path="/fuel" sp={sp} t={t} />
    </>
  );
}
