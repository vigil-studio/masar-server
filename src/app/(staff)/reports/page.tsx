import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { fmtSar } from '@/lib/money';
import { parsePeriod } from '@/lib/time';
import { REPORT_TYPES, buildReport, canRunReport, reportTitle, type ReportType, type Cell, type Col } from '@/server/reports';
import { Empty, Head, Tabs } from '@/components/ui';
import { Period } from '@/components/Period';
import { AutoSelect } from '@/components/AutoSelect';
import { Pager } from '@/components/Pager';
import { paging } from '@/lib/paging';
import { DomainError } from '@/lib/errors';
import { ACCIDENT_STATUS, DOC_STATUS, DOC_TYPE, lbl } from '@/lib/labels';

export default async function Reports({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('reports.view')) notFound();
  const { t, locale } = await getT();
  const raw = await searchParams;
  const one = (k: string) => { const v = raw[k]; return Array.isArray(v) ? v[0] : v; };
  const sp = { type: one('type'), from: one('from'), to: one('to'), status: one('status') ?? '', docType: one('docType') ?? '', vehicles: raw.v !== undefined ? ([] as string[]).concat(raw.v).join(',') : one('vehicles') };
  const { from, to } = parsePeriod(sp);
  const allowed = REPORT_TYPES.filter((r) => canRunReport(ctx, r));
  // «عرض التقارير» بلا صلاحية أي قسم: لا تقرير يُعرض، والصفحة تقول ذلك بدل أن تنكسر
  if (!allowed.length) return (<><Head title={t('التقارير', 'Reports')} /><section className="card"><Empty title={t('لا تقارير متاحة لدورك', 'No reports are available for your role')}><p className="small muted">{t('كل تقرير يتبع صلاحية قسمه: السيارات، العقود، البلاغات، الحوادث، الوثائق أو المبالغ. اطلب من المالك إضافة ما تحتاجه.', 'Each report follows its section permission: vehicles, contracts, issues, accidents, documents or amounts. Ask the owner to add what you need.')}</p></Empty></section></>);
  const type: ReportType = allowed.includes(sp.type as ReportType) ? (sp.type as ReportType) : allowed[0];
  const vehicles = await prisma.vehicle.findMany({ where: { companyId: ctx.user.companyId }, select: { id: true, code: true, plate: true } });
  vehicles.sort(byCode);
  const sel = (sp.vehicles ?? '').split(',').map(Number).filter((n) => vehicles.some((v) => v.id === n));
  const statuses = type === 'accidents' ? { OPEN: { ar: 'كل المفتوحة', en: 'All open' }, ...ACCIDENT_STATUS } : type === 'documents' ? DOC_STATUS : {};
  const status = sp.status in statuses ? sp.status : '', docType = type === 'documents' && sp.docType in DOC_TYPE ? sp.docType : '';
  // تقرير أكبر من الحد: نعرض الطلب بتضييق الفترة داخل الصفحة نفسها، ونبقي المرشحات ليعدّلها المستخدم
  let tooBig: string | null = null;
  const r = await buildReport(ctx, type, from, to, locale, { vehicleIds: sel.length ? sel : undefined, status, docType }).catch((e: unknown) => {
    if (e instanceof DomainError && e.code === 'TOO_MANY_ROWS') { tooBig = locale === 'ar' ? e.ar : e.en; return { type, title: reportTitle(type, locale), from, to, columns: [], rows: [], notes: [] } as Awaited<ReturnType<typeof buildReport>>; }
    throw e;
  });
  const more = { ...(status ? { status } : {}), ...(docType ? { docType } : {}) };
  const pg = paging(raw, r.rows.length, 100);
  const qs = (o: Record<string, string>) => new URLSearchParams({ type, from, to, ...(sel.length ? { vehicles: sel.join(',') } : {}), ...more, ...o }).toString();
  const fmt = (c: Cell, col: Col) => (c == null ? '—' : col.kind === 'sar' && typeof c === 'number' ? fmtSar(c, locale, false) : typeof c === 'number' ? c.toLocaleString('en-US') : c);
  return (
    <>
      <Head title={t('التقارير', 'Reports')} sub={t('التصدير يطبّق نفس المرشحات والصلاحيات ولغة الواجهة الحالية.', 'Exports apply the same filters, permissions and current language.')} actions={ctx.perms.has('reports.export') && (
        <div className="row">
          <a className="btn small" href={`/api/export?${qs({ format: 'xlsx', lang: locale })}`} download data-testid="export-xlsx">{t('تصدير Excel', 'Export Excel')}</a>
          {process.env.PDF_EXPORT !== 'off' && <a className="btn small" href={`/api/export?${qs({ format: 'pdf', lang: locale })}`} download data-testid="export-pdf">{t('تصدير PDF', 'Export PDF')}</a>}
        </div>
      )} />
      <Tabs items={allowed.map((k) => ({ href: `/reports?${new URLSearchParams({ type: k, from, to, ...(sel.length ? { vehicles: sel.join(',') } : {}) })}`, label: reportTitle(k, locale), current: k === type }))} />
      <div className="toolbar">
        {type !== 'documents' && <Period path="/reports" from={from} to={to} t={t} extra={{ type, ...more, ...(sel.length ? { vehicles: sel.join(',') } : {}) }} />}
        {Object.keys(statuses).length > 0 && <form method="get" className="row">
          <input type="hidden" name="type" value={type} /><input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} />{sel.length > 0 && <input type="hidden" name="vehicles" value={sel.join(',')} />}
          {type === 'documents' && <AutoSelect name="docType" defaultValue={docType} aria-label={t('نوع الوثيقة', 'Document type')}><option value="">{t('كل الأنواع', 'All types')}</option>{Object.keys(DOC_TYPE).map((k) => <option key={k} value={k}>{lbl(DOC_TYPE, k, locale)}</option>)}</AutoSelect>}
          <AutoSelect name="status" defaultValue={status} aria-label={t('الحالة', 'Status')}><option value="">{t('كل الحالات', 'All statuses')}</option>{Object.keys(statuses).map((k) => <option key={k} value={k}>{lbl(statuses, k, locale)}</option>)}</AutoSelect>
          <noscript><button className="btn small">{t('تطبيق', 'Apply')}</button></noscript></form>}
        <details className="pop">
          <summary className="btn small">{t('السيارات', 'Vehicles')}: {sel.length ? sel.length : t('الكل', 'All')}</summary>
          <form method="get" className="card">
            <input type="hidden" name="type" value={type} /><input type="hidden" name="from" value={from} /><input type="hidden" name="to" value={to} />{Object.entries(more).map(([k, v]) => <input key={k} type="hidden" name={k} value={v} />)}
            <VehiclePicker vehicles={vehicles.map((v) => ({ id: v.id, label: `${v.code} — ${v.plate}` }))} selected={sel} />
            <p className="tiny muted">{t('بلا تحديد = كل السيارات.', 'None selected = all vehicles.')}</p>
            <button className="btn small primary">{t('تطبيق', 'Apply')}</button>
          </form>
        </details>
      </div>
      <section className="card flush">
        {tooBig ? <Empty title={tooBig} /> : r.rows.length === 0 ? <Empty title={t('لا توجد بيانات في هذه الفترة', 'No data in this period')} /> : <div className="table-wrap"><table>
          <thead><tr>{r.columns.map((c) => <th key={c.key} className={c.kind === 'text' ? '' : 'num'}>{c.label}</th>)}</tr></thead>
          <tbody>{r.rows.slice(pg.skip, pg.skip + pg.take).map((row, i) => <tr key={i}>{row.map((c, j) => <td key={j} className={r.columns[j].kind !== 'text' ? 'num' : String(c ?? '').length < 26 ? 'nowrap' : ''}>{fmt(c, r.columns[j])}</td>)}</tr>)}</tbody>
          {r.totals && <tfoot><tr>{r.totals.map((c, j) => <td key={j} className={r.columns[j].kind === 'text' ? 'strong' : 'num strong'}>{c === '' ? '' : fmt(c, r.columns[j])}</td>)}</tr></tfoot>}
        </table></div>}
      </section>
      <Pager p={pg} path="/reports" sp={{ type, from, to, ...more, ...(sel.length ? { vehicles: sel.join(',') } : {}) }} t={t} note={t('التصدير يشمل كل الصفوف.', 'Exports include every row.')} />
      <ul className="notes">{r.notes.map((n, i) => <li key={i}>{n}</li>)}</ul>
    </>
  );
}

function VehiclePicker({ vehicles, selected }: { vehicles: { id: number; label: string }[]; selected: number[] }) {
  // بدون JavaScript: قيمة واحدة «vehicles» تُبنى من مربعات متعددة بنفس الاسم v ثم تُدمج في الخادم
  return (
    <div className="stack" style={{ gap: 4, maxHeight: 260, overflow: 'auto' }}>
      {vehicles.map((v) => <label key={v.id} className="check small"><input type="checkbox" name="v" value={v.id} defaultChecked={selected.includes(v.id)} /> {v.label}</label>)}
    </div>
  );
}
