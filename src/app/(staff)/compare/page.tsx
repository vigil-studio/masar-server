import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, nf, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { OWNERSHIP, lbl } from '@/lib/labels';
import { computeCosts } from '@/server/costs';
import { activeContractFor } from '@/server/views';
import { todayRiyadh } from '@/lib/time';
import { Empty, Head } from '@/components/ui';
import { fmtDuration } from '@/components/CostCard';

export default async function Compare({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('costs.view') || !ctx.perms.has('reports.view')) notFound();
  const { t, locale } = await getT();
  const raw = await searchParams;
  const one = (k: string) => { const v = raw[k]; return Array.isArray(v) ? v[0] : v; };
  const { from, to } = parsePeriod({ from: one('from'), to: one('to') });
  const cid = ctx.user.companyId;
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false }, include: { contractLinks: { include: { contract: { include: { office: true } } } } } })).sort(byCode);
  const sel = ([] as string[]).concat(raw.v ?? []).map(Number).filter((n) => vehicles.some((v) => v.id === n)).slice(0, 6);
  const chosen = vehicles.filter((v) => sel.includes(v.id));
  const costs = chosen.length ? await computeCosts(cid, from, to, chosen.map((v) => v.id)) : new Map();
  const openIssues = chosen.length ? await prisma.issue.groupBy({ by: ['vehicleId'], where: { vehicleId: { in: sel }, stage: { kind: { in: ['OPEN', 'WORKING'] } } }, _count: true }) : [];
  const N = nf(locale);
  const today = todayRiyadh();
  type Row = { label: string; cells: (string | null)[]; key?: boolean };
  const rows: Row[] = chosen.length ? [
    { label: t('الملكية', 'Ownership'), cells: chosen.map((v) => lbl(OWNERSHIP, v.ownership, locale)) },
    { label: t('مكتب التأجير والعقد', 'Office & contract'), cells: chosen.map((v) => { const c = activeContractFor(v.contractLinks, today) as null | (typeof v.contractLinks)[number]['contract']; return c ? `${c.office.name} · ${c.number}` : '—'; }) },
    { label: t('الإيجار', 'Rent'), cells: chosen.map((v) => fmtSar(costs.get(v.id)!.rent, locale)) },
    { label: t('الوقود', 'Fuel'), cells: chosen.map((v) => fmtSar(costs.get(v.id)!.fuel, locale)) },
    { label: t('إصلاح غير مشمول', 'Non-covered repair'), cells: chosen.map((v) => fmtSar(costs.get(v.id)!.repair, locale)) },
    { label: t('مصاريف أخرى', 'Other expenses'), cells: chosen.map((v) => fmtSar(costs.get(v.id)!.other, locale)) },
    { label: t('تسويات مخصومة', 'Settlements deducted'), cells: chosen.map((v) => { const s = costs.get(v.id)!.settlements; return s ? `− ${fmtSar(s, locale)}` : fmtSar(0, locale); }) },
    { key: true, label: t('صافي التكلفة المعتمدة', 'Net approved cost'), cells: chosen.map((v) => fmtSar(costs.get(v.id)!.net, locale)) },
    { label: t('بانتظار الاعتماد (غير محسوب)', 'Pending (not counted)'), cells: chosen.map((v) => { const p = costs.get(v.id)!.pending; return p.count ? `${fmtSar(p.amount, locale)} (${p.count})` : '—'; }) },
    { label: t('مدة التوقف', 'Downtime'), cells: chosen.map((v) => fmtDuration(costs.get(v.id)!.downtimeMs, locale)) },
    { label: t('بلاغات مفتوحة الآن', 'Open issues now'), cells: chosen.map((v) => N.format(openIssues.find((o) => o.vehicleId === v.id)?._count ?? 0)) },
    { label: t('طلبات مطابقة', 'Matched orders'), cells: chosen.map((v) => N.format(costs.get(v.id)!.orders.matched)) },
    { key: true, label: t('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة', 'Vehicle cost per order, before driver wages, incl. VAT'), cells: chosen.map((v) => { const c = costs.get(v.id)!; return c.orders.status === 'OK' && c.perOrder != null ? fmtSar(c.perOrder, locale) + (c.orders.through ? t(` (حتى ${fmtDay(c.orders.through, 'ar')})`, ` (to ${fmtDay(c.orders.through, 'en')})`) : '') : c.orders.status === 'NO_ORDERS' ? t('لا توجد طلبات', 'No orders') : c.orders.status === 'NO_REPORT' ? t('لا يوجد تقرير طلبات', 'No order report') : t('بيانات الطلبات ناقصة', 'Orders data incomplete'); }) },
  ] : [];
  return (
    <>
      <Head title={t('المقارنة', 'Comparison')} sub={t('عرض الأرقام جنبًا إلى جنب لنفس الفترة. لا يُصدر النظام حكمًا بأن سيارة أو مكتبًا «أفضل»: الفروق قد تعود لطبيعة العمل أو المنطقة أو المدة.', 'Figures side by side for the same period. The system does not judge any vehicle or office “better”: differences may come from workload, area or duration.')} />
      <form method="get" className="card sect">
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field"><span>{t('من', 'From')}</span><input type="date" name="from" defaultValue={from} /></label>
          <label className="field"><span>{t('إلى', 'To')}</span><input type="date" name="to" defaultValue={to} /></label>
        </div>
        <fieldset className="mt-s"><legend>{t('اختر من 2 إلى 6 سيارات', 'Pick 2 to 6 vehicles')}</legend>
          <div className="row">{vehicles.map((v) => <label key={v.id} className="check small"><input type="checkbox" name="v" value={v.id} defaultChecked={sel.includes(v.id)} /> {v.code}</label>)}</div>
        </fieldset>
        <button className="btn primary mt-s">{t('قارن', 'Compare')}</button>
      </form>
      {chosen.length < 2 ? <section className="card"><Empty title={t('اختر سيارتين على الأقل للمقارنة', 'Pick at least two vehicles to compare')} /></section> : (
        <section className="card flush">
          <div className="table-wrap"><table className="compare">
            <thead><tr><th>{t('البند', 'Item')}</th>{chosen.map((v) => <th key={v.id} className="num">{v.code}<div className="tiny muted" style={{ fontWeight: 400 }}>{v.plate}</div></th>)}</tr></thead>
            <tbody>{rows.map((r) => <tr key={r.label} className={r.key ? 'key' : undefined}><td>{r.label}</td>{r.cells.map((c, i) => <td key={i} className="num">{c}</td>)}</tr>)}</tbody>
          </table></div>
        </section>
      )}
      <p className="tiny muted mt-s">{t('المبالغ بالريال شاملة الضريبة. المعتمد فقط محسوب.', 'Amounts in SAR incl. VAT. Approved items only.')}</p>
    </>
  );
}
