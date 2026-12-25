import { idOf } from '@/lib/paging';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { loadSpans, matchSingle, matchDaily } from '@/server/matching';
import { MATCH_REASON, lbl } from '@/lib/labels';
import { Badge, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { closeRejectedAction, commitImportAction, discardImportAction } from '@/app/actions/admin';
import { otherSourceRows, otherSourceText, replaceableRows, replacedRows } from '@/server/orders';

const SHOW = 200;

export default async function Batch({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('orders.import') && !ctx.perms.has('reports.view')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const b = await prisma.orderImport.findFirst({ where: { id: idOf((await params).id), companyId: cid } });
  if (!b) notFound();
  const rows = await prisma.orderRow.findMany({ where: { importId: b.id }, orderBy: [{ day: 'asc' }, { id: 'asc' }] });
  const { errors, conflicts, closed } = JSON.parse(b.errors) as { closed?: { reason: string; by: string; at: string }; errors: { row: number; ar: string; en: string }[]; conflicts: { row: number; ar: string; en: string }[] };
  // صفوف صالحة لها طلبات مستوردة من مصدر آخر: لا تُضاف إلا بتأكيد صريح
  const other = otherSourceRows(b.errors);
  // صفوف تخالف قيمة معتمدة: تُرفض، إلا إذا اختار المستخدم أن تحل محلها
  const replace = replaceableRows(b.errors), differs = new Set(replace.map((r) => r.row)), replaced = replacedRows(b.errors);
  const brief = (r: { orderAt: string | null; day: string; driverCode: string; count: number }) => <><span className="ltr">{r.driverCode}</span> · {r.orderAt ? fmtTime(new Date(r.orderAt), locale) : <>{fmtDay(r.day, locale)} · {r.count} {t('طلب', 'orders')}</>}</>;
  const drivers = await prisma.user.findMany({ where: { companyId: cid, driverCode: { not: null } }, select: { id: true, driverCode: true } });
  const byCode = new Map(drivers.map((d) => [d.driverCode!, d]));
  const vehicles = new Map((await prisma.vehicle.findMany({ where: { companyId: cid }, select: { id: true, code: true } })).map((v) => [v.id, v]));
  // المطابقة تُحسب الآن من العهد الحالية (قد تتغير إن صُحّحت عهدة لاحقًا)
  const spans = await loadSpans(cid, undefined, { from: b.periodStart, to: b.periodEnd });
  const matched = rows.map((r) => { const d = byCode.get(r.driverCode); const s = d ? spans.get(d.id) : undefined; const m = !d ? { vehicleId: null, reason: 'UNKNOWN_DRIVER' as const } : r.kind === 'SINGLE' ? matchSingle(s, r.orderAt!) : matchDaily(s, r.day); return { r, m }; });
  const ok = matched.filter((x) => x.m.vehicleId);
  const bad = matched.filter((x) => !x.m.vehicleId);
  const total = rows.reduce((s, r) => s + r.count, 0);
  const okOrders = ok.reduce((s, x) => s + x.r.count, 0);
  const perVehicle = new Map<number, number>();
  for (const x of ok) perVehicle.set(x.m.vehicleId!, (perVehicle.get(x.m.vehicleId!) ?? 0) + x.r.count);
  const issues = [...errors.map((e) => ({ ...e, kind: 'error' })), ...conflicts.map((e) => ({ ...e, kind: 'conflict' }))].sort((a, b) => a.row - b.row);
  return (
    <>
      <Head title={t(`دفعة طلبات #${b.id}`, `Order batch #${b.id}`)} crumbs={[{ href: '/orders', label: t('الطلبات', 'Orders') }]} sub={<>{b.sourceName} · {fmtDay(b.periodStart, locale)} – {fmtDay(b.periodEnd, locale)} · <span className="ltr">{b.fileName}</span> {b.status === 'COMMITTED' ? <Badge tone="ok">{t('معتمدة', 'Committed')}</Badge> : b.status === 'PREVIEW' ? <Badge tone="hot">{t('معاينة — لم تُستورد بعد', 'Preview — not imported yet')}</Badge> : <Badge tone="info">{t('ملغاة', 'Discarded')}</Badge>}</>} />
      <div className="kpis k4">
        <div className="kpi"><div className="label">{t('صفوف الملف', 'File rows')}</div><div className="value">{b.totalRows}</div></div>
        <div className="kpi"><div className="label">{t('صالحة', 'Valid')}</div><div className="value">{b.validRows}</div><div className="sub">{total} {t('طلب', 'orders')}</div></div>
        <div className="kpi"><div className="label">{t('مرفوضة أو مكررة', 'Rejected or duplicate')}</div><div className="value">{b.errorRows + b.conflictRows}</div></div>
        <div className="kpi"><div className="label">{t('مطابقة لسيارة', 'Matched to a vehicle')}</div><div className="value">{okOrders}</div><div className="sub">{t('غير مطابقة', 'unmatched')}: {total - okOrders}</div></div>
      </div>
      {b.status === 'PREVIEW' && ctx.perms.has('orders.import') && (
        <section className="card mt">
          <h2>{t('اعتماد الاستيراد', 'Confirm import')}</h2>
          {issues.length > 0 && <div className="notice warn small">{t('في الملف صفوف مرفوضة أو مكررة. الأفضل تصحيحها وإعادة الرفع. إن اعتمدت الآن ستُستورد الصفوف الصالحة فقط، وتظهر تكلفة الطلب «بيانات الطلبات ناقصة» للسيارات التي استخدمها مناديب الصفوف المرفوضة، حتى تستورد بديلها.', 'The file has rejected or duplicate rows. Best to fix and re-upload. Committing now imports valid rows only, and per-order cost shows “orders data incomplete” for vehicles used by the drivers on the rejected rows, until you import their replacements.')}</div>}
          {other.length > 0 && <div className="notice warn small" data-testid="other-source">{t(`${other.length} صف له طلبات مستوردة من مصدر آخر للمندوب واليوم نفسه أو برقم الطلب نفسه. إن كان هذا التقرير نفسه وكُتب مصدره باسم آخر، فألغِ المعاينة وأعد الرفع باختيار المصدر المسجل، وإلا حُسبت الطلبات مرتين. وإن كانت طلبات مختلفة من تطبيق آخر فأكّد إضافتها.`, `${other.length} row(s) already have orders imported from another source for the same driver and day, or with the same order ID. If this is the same report under a differently written source, discard the preview and upload it again choosing the registered source; otherwise the orders are counted twice. If they are different orders from another app, confirm adding them.`)}</div>}
          {replace.length > 0 && <div className="notice warn small" data-testid="replace-stored">{t(`${replace.length} صف يخالف قيمة معتمدة سابقًا من المصدر نفسه، والقيمتان مذكورتان في القائمة أدناه. إن كان هذا الملف تصحيحًا فاختر استبدال المعتمد به، وتُحفظ القيمتان في سجل النشاط. وإلا يبقى المعتمد كما هو.`, `${replace.length} row(s) differ from values already imported from this source; both values are listed below. If this file is a correction, choose to replace the imported values with it; both are kept in the activity log. Otherwise the imported values stay as they are.`)}</div>}
          <div className="row mt-s">
            <ActionForm action={commitImportAction} submit={t('اعتماد واستيراد', 'Commit import')} submitClass="btn primary">
              <input type="hidden" name="id" value={b.id} />
              {replace.length > 0 && <label className="check small"><input type="checkbox" name="replaceStored" /> {t('استبدل القيم المعتمدة المخالفة بقيم هذا الملف', 'Replace the differing imported values with this file’s values')}</label>}
              {issues.length > 0 && <label className="check small"><input type="checkbox" name="acceptRejected" required={issues.length > replace.length} /> {t('أفهم أن الصفوف المرفوضة لن تُستورد', 'I understand rejected rows will not be imported')}</label>}
              {other.length > 0 && <label className="check small"><input type="checkbox" name="confirmOtherSource" required /> {t('أؤكد أنها طلبات مختلفة من مصدر آخر، وتُضاف فوق المستورد', 'I confirm these are different orders from another source, to be added on top of what is imported')}</label>}
            </ActionForm>
            <ActionForm action={discardImportAction} submit={t('إلغاء المعاينة', 'Discard preview')} submitClass="btn">
              <input type="hidden" name="id" value={b.id} />
            </ActionForm>
          </div>
        </section>
      )}
      {b.status === 'COMMITTED' && errors.length > 0 && (closed || ctx.perms.has('orders.import')) && (
        <section className="card mt" data-testid="close-rejected">
          <h2>{t('أثر الصفوف المرفوضة', 'Effect of rejected rows')}</h2>
          {closed ? <p className="small">{t('أُغلقت', 'Closed')} · {closed.by} · {fmtTime(new Date(closed.at), locale)} · {closed.reason}</p> : <>
            <p className="small">{t('الأفضل استيراد البديل، فيزول الأثر وحده. إن راجعتها ولا بديل لها، أغلقها بسبب. لن تُضاف طلباتها، ويظهر ذلك بجانب التكلفة.', 'Best to import the replacement; the effect then clears itself. If you reviewed them and there is none, close them with a reason. Their orders are not added, and this is shown next to the cost.')}</p>
            <ActionForm action={closeRejectedAction} submit={t('إغلاق الصفوف المرفوضة', 'Close rejected rows')} submitClass="btn">
              <input type="hidden" name="id" value={b.id} />
              <label className="field"><span>{t('السبب', 'Reason')}</span><input name="reason" required minLength={3} maxLength={300} /></label>
            </ActionForm></>}
        </section>
      )}
      {issues.length > 0 && (
        <section className="card flush mt">
          <h2>{t('الصفوف المرفوضة', 'Rejected rows')}</h2>
          <div className="table-wrap"><table>
            <thead><tr><th className="num">{t('الصف', 'Row')}</th><th>{t('السبب', 'Reason')}</th></tr></thead>
            <tbody>{issues.map((e, i) => <tr key={i}><td className="num">{e.row}</td><td className="small">{locale === 'ar' ? e.ar : e.en} {e.kind === 'conflict' ? <Badge tone="info">{t('مكرر', 'Duplicate')}</Badge> : differs.has(e.row) && <Badge tone="hot">{t('يخالف المعتمد', 'Differs from imported')}</Badge>}</td></tr>)}</tbody>
          </table></div>
        </section>
      )}
      {other.length > 0 && b.status !== 'DISCARDED' && (
        <section className="card flush mt">
          <h2>{b.status === 'COMMITTED' ? t('أُضيفت بتأكيد: صفوف لها طلبات من مصدر آخر', 'Added on confirmation: rows with orders from another source') : t('صفوف لها طلبات من مصدر آخر', 'Rows with orders from another source')} <span className="muted small">({other.length})</span></h2>
          <div className="table-wrap"><table>
            <thead><tr><th className="num">{t('الصف', 'Row')}</th><th>{t('التقاطع', 'Overlap')}</th></tr></thead>
            <tbody>{other.slice(0, SHOW).map((e, i) => <tr key={i}><td className="num">{e.row}</td><td className="small">{otherSourceText(e)[locale === 'ar' ? 'ar' : 'en']}</td></tr>)}</tbody>
          </table></div>
          {other.length > SHOW && <p className="small muted" style={{ padding: '0 18px' }}>{t(`تظهر أول ${SHOW}.`, `Showing the first ${SHOW}.`)}</p>}
        </section>
      )}
      {replaced.length > 0 && (
        <section className="card flush mt">
          <h2>{t('قيم معتمدة استبدلتها هذه الدفعة', 'Imported values replaced by this batch')} <span className="muted small">({replaced.length})</span></h2>
          <div className="table-wrap"><table>
            <thead><tr><th className="num">{t('الصف', 'Row')}</th><th>{t('الطلب', 'Order')}</th><th>{t('كانت', 'Before')}</th><th>{t('صارت', 'After')}</th></tr></thead>
            <tbody>{replaced.slice(0, SHOW).map((r) => <tr key={r.row}><td className="num">{r.row}</td><td className="small ltr">{r.orderRef ?? '—'}</td><td className="small">{r.old.map((x) => <div key={x.id}>{brief(x)}</div>)}</td><td className="small">{brief(r)}</td></tr>)}</tbody>
          </table></div>
          {replaced.length > SHOW && <p className="small muted" style={{ padding: '0 18px' }}>{t(`تظهر أول ${SHOW}.`, `Showing the first ${SHOW}.`)}</p>}
        </section>
      )}
      {b.status === 'COMMITTED' && rows.length < b.validRows && <p className="small muted mt">{t(`${b.validRows - rows.length} صف من هذه الدفعة حلّت محله لاحقًا دفعة مصححة، والقيمتان في سجل النشاط.`, `${b.validRows - rows.length} row(s) of this batch were later replaced by a corrected report; both values are in the activity log.`)}</p>}
      {b.status === 'DISCARDED' && <p className="small muted mt">{t('أُلغيت هذه المعاينة وحُذفت صفوفها وقائمة ملاحظاتها. الأرقام أعلاه كما كانت وقت المعاينة.', 'This preview was discarded; its rows and notes were deleted. The figures above are as they were at preview time.')}</p>}
      <div className="grid g2 mt">
        <section className="card flush">
          <h2>{t('المطابق لكل سيارة', 'Matched per vehicle')}</h2>
          <div className="table-wrap"><table><tbody>
            {[...perVehicle].sort((a, b) => b[1] - a[1]).map(([vid, n]) => <tr key={vid}><td><Link href={`/vehicles/${vid}?from=${b.periodStart}&to=${b.periodEnd}`}><VCode code={vehicles.get(vid)?.code ?? '?'} /></Link></td><td className="num">{n}</td></tr>)}
          </tbody></table></div>
        </section>
        <section className="card flush">
          <h2>{t('صفوف لم تُطابق', 'Unmatched rows')} <span className="muted small">({bad.length})</span></h2>
          {bad.length === 0 ? <p className="small muted" style={{ padding: '0 18px' }}>{t('كل الصفوف الصالحة طوبقت.', 'All valid rows matched.')}</p> : <div className="table-wrap"><table>
            <thead><tr><th>{t('اليوم', 'Day')}</th><th>{t('المندوب', 'Driver')}</th><th className="num">{t('الطلبات', 'Orders')}</th><th>{t('السبب', 'Reason')}</th></tr></thead>
            <tbody>{bad.slice(0, 200).map(({ r, m }) => <tr key={r.id}><td className="small nowrap">{r.orderAt ? fmtTime(r.orderAt, locale) : fmtDay(r.day, locale)}</td><td className="ltr small">{r.driverCode}</td><td className="num">{r.count}</td><td className="small">{lbl(MATCH_REASON, m.reason ?? '', locale)}</td></tr>)}</tbody>
          </table></div>}
        </section>
      </div>
    </>
  );
}
