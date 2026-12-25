import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { addDays, monthRange, todayRiyadh } from '@/lib/time';
import { Badge, Empty, Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { previewImportAction } from '@/app/actions/admin';
import { orderSources } from '@/server/orders';

export default async function Orders() {
  const ctx = await staffCtx();
  if (!ctx.perms.has('orders.import') && !ctx.perms.has('reports.view')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const batches = await prisma.orderImport.findMany({ where: { companyId: cid, status: { in: ['COMMITTED', 'PREVIEW'] } }, orderBy: { createdAt: 'desc' }, omit: { errors: true }, take: 50 });
  const users = new Map((await prisma.user.findMany({ where: { companyId: cid, id: { in: [...new Set(batches.map((b) => b.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  // المصدر الافتراضي آخر مصدر معتمد للشركة، وهو نفسه بأي لغة للواجهة (اسم يختلف بين اللغتين كان يحسب الطلب نفسه مرتين)
  const sources = ctx.perms.has('orders.import') ? await orderSources(cid) : [];
  const today = todayRiyadh(), m = monthRange(today), yesterday = addDays(today, -1), end = yesterday < m.from ? today : yesterday;
  return (
    <>
      <Head title={t('الطلبات والمطابقة', 'Orders & matching')} sub={t('تقارير الطلبات تُستورد من ملف، وتُطابق بالسيارة عبر رقم المندوب الثابت والعهدة ووقت الطلب فقط.', 'Order reports are imported from a file and matched to vehicles only by stable driver ID, custody and order time.')} />
      <div className="grid g-side">
        <div className="stack">
          {ctx.perms.has('orders.import') && (
            <section className="card">
              <h2>{t('استيراد تقرير', 'Import a report')}</h2>
              <ActionForm action={previewImportAction} submit={t('رفع ومعاينة', 'Upload and preview')} pending={t('جارٍ الفحص…', 'Checking…')}>
                <div className="form-grid">
                  <label className="field"><span>{t('مصدر التقرير', 'Report source')}</span><input name="sourceName" list="order-sources" defaultValue={sources[0]?.name ?? ''} placeholder={t('اسم تطبيق التوصيل', 'Delivery app name')} required maxLength={60} autoComplete="off" /><datalist id="order-sources">{sources.map((s) => <option key={s.name} value={s.name} />)}</datalist><small>{t('يُستخدم لمنع تكرار نفس الطلب من نفس المصدر. اختر المصدر المسجل من القائمة بدل كتابته من جديد؛ اختلاف المسافات وحالة الأحرف لا يصنع مصدرًا آخر.', 'Used to prevent importing the same order twice from the same source. Pick the registered source from the list instead of retyping it; spacing and letter case do not make a different source.')}</small></label>
                  <label className="field"><span>{t('الملف (CSV أو Excel)', 'File (CSV or Excel)')}</span><input type="file" name="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required /></label>
                  <label className="field"><span>{t('فترة التقرير من', 'Report period from')}</span><input type="date" name="periodStart" defaultValue={m.from} required /></label>
                  <label className="field"><span>{t('إلى', 'to')}</span><input type="date" name="periodEnd" defaultValue={end} max={today} required /><small>{t('اختر آخر يوم مكتمل في التقرير. الأيام داخل الفترة بلا صفوف تعني «صفر طلبات» لا «بيانات ناقصة».', 'Choose the last complete day in the report. Days inside the period with no rows mean zero orders, not missing data.')}</small></label>
                </div>
              </ActionForm>
            </section>
          )}
          <section className="card flush">
            <h2>{t('الدفعات', 'Batches')}</h2>
            {batches.length === 0 ? <Empty title={t('لم يُستورد أي تقرير بعد', 'No reports imported yet')} /> : <div className="table-wrap"><table>
              <thead><tr><th>#</th><th>{t('المصدر', 'Source')}</th><th>{t('الفترة', 'Period')}</th><th className="num">{t('صالحة', 'Valid')}</th><th className="num">{t('مرفوضة', 'Rejected')}</th><th>{t('الحالة', 'Status')}</th><th className="hide-m">{t('بواسطة', 'By')}</th></tr></thead>
              <tbody>{batches.map((b) => (
                <tr key={b.id}>
                  <td><Link className="rowlink" href={`/orders/${b.id}`}>#{b.id}</Link></td>
                  <td className="small">{b.sourceName}<div className="tiny muted ltr">{b.fileName}</div></td>
                  <td className="small nowrap">{fmtDay(b.periodStart, locale)} – {fmtDay(b.periodEnd, locale)}</td>
                  <td className="num">{b.validRows}</td>
                  <td className="num">{b.errorRows + b.conflictRows}</td>
                  <td>{b.status === 'COMMITTED' ? <Badge tone="ok">{t('معتمدة', 'Committed')}</Badge> : <Badge tone="hot">{t('معاينة', 'Preview')}</Badge>}</td>
                  <td className="small hide-m">{users.get(b.createdById)}<div className="tiny muted">{fmtTime(b.createdAt, locale)}</div></td>
                </tr>))}</tbody>
            </table></div>}
          </section>
        </div>
        <aside className="stack">
          <section className="card">
            <h2>{t('قالب الاستيراد', 'Import template')}</h2>
            <p className="small">{t('يدعم نوعين في نفس الملف: طلب مفرد (single) أو إجمالي يومي للمندوب (daily).', 'Supports two row types: a single order or a daily total per driver.')}</p>
            <div className="stack">
              <a className="btn" href="/api/orders/template?format=xlsx&example=1" download>{t('تنزيل القالب Excel مع مثال', 'Download Excel template with example')}</a>
              <a className="btn" href="/api/orders/template?format=csv&example=1" download>{t('تنزيل القالب CSV مع مثال', 'Download CSV template with example')}</a>
              <a className="btn small" href="/api/orders/template?format=xlsx" download>{t('قالب Excel فارغ', 'Empty Excel template')}</a>
            </div>
          </section>
          <section className="card">
            <h2>{t('قواعد المطابقة', 'Matching rules')}</h2>
            <ul className="small" style={{ margin: 0, paddingInlineStart: 18 }}>
              <li>{t('الطلب المفرد يُنسب للسيارة التي كانت بعهدة المندوب وقت الطلب.', 'A single order goes to the vehicle in the driver’s custody at that time.')}</li>
              <li>{t('الإجمالي اليومي يُنسب فقط إذا استخدم المندوب سيارة واحدة في ذلك اليوم.', 'A daily total is attributed only if the driver used one vehicle that day.')}</li>
              <li>{t('لا مطابقة بالاسم أو التخمين.', 'No matching by name or guesswork.')}</li>
              <li>{t('ما لا يُطابق يظهر مع السبب، ويجعل تكلفة الطلب «بيانات الطلبات ناقصة» للسيارات المتأثرة وحدها.', 'Unmatched rows appear with the reason and make per-order cost “orders data incomplete” for the affected vehicles only.')}</li>
            </ul>
          </section>
        </aside>
      </div>
    </>
  );
}
