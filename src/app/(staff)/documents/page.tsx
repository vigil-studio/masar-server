import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Search } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { isDay } from '@/lib/time';
import { one, paging, withParams, type SP, flat } from '@/lib/paging';
import { DOC_STATUS, DOC_TYPE, lbl } from '@/lib/labels';
import { DOC_STATUSES, documentRows } from '@/server/documents';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { AutoSelect } from '@/components/AutoSelect';
import { Pager } from '@/components/Pager';
import { DocDate, daysLeftText } from '@/components/documents';

export default async function Documents({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('documents.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const q = one(sp, 'q'), type = one(sp, 'type') in DOC_TYPE ? one(sp, 'type') : '', status = one(sp, 'status') in DOC_STATUS ? one(sp, 'status') : '';
  const from = isDay(one(sp, 'from')) ? one(sp, 'from') : undefined, to = isDay(one(sp, 'to')) ? one(sp, 'to') : undefined;
  const all = await documentRows(ctx, { q, type, from, to });
  const rows = status ? all.filter((r) => r.status === status) : all;
  const pg = paging(sp, rows.length, 40);
  const n = (s: string) => all.filter((r) => r.status === s).length;
  const manage = ctx.perms.has('documents.manage'), filtered = !!(q || type || from || to);
  return (
    <>
      <Head title={t('وثائق السيارات', 'Vehicle documents')} sub={t('الحالة من التاريخ المسجّل في المنصة، وليست تحققًا رسميًا من الجهة.', 'Status comes from the recorded date; it is not an official verification.')} actions={<>
        {ctx.perms.has('reports.view') && <Link className="btn small" href={withParams('/reports', {}, { type: 'documents', status, docType: type })}>{t('تقرير الوثائق', 'Documents report')}</Link>}
        {manage && <Link className="btn primary small" href="/documents/new">{t('رفع وثيقة', 'Upload document')}</Link>}
      </>} />
      <section className="panel-x lst" aria-label={t('الوثائق', 'Documents')}>
        <nav className="filters" aria-label={t('تصفية حسب الحالة', 'Filter by status')}>
          <Link className="flt" href={withParams('/documents', sp, { status: null, page: null })} aria-current={!status ? 'true' : undefined} scroll={false}>{t('الكل', 'All')} <b>{all.length}</b></Link>
          {DOC_STATUSES.map((s) => <Link key={s} className="flt" href={withParams('/documents', sp, { status: s, page: null })} aria-current={status === s ? 'true' : undefined} scroll={false}>{s === 'NO_EXPIRY' ? t('بلا تاريخ انتهاء', 'No expiry date') : lbl(DOC_STATUS, s, locale)} <b>{n(s)}</b></Link>)}
        </nav>
        <form className="f-tools" method="get" role="search">
          {status && <input type="hidden" name="status" value={status} />}
          <label className="f-search"><Search size={17} strokeWidth={1.75} className="ic" aria-hidden="true" /><input type="search" name="q" defaultValue={q} placeholder={t('رقم السيارة أو اللوحة', 'Vehicle number or plate')} aria-label={t('بحث في الوثائق', 'Search documents')} /></label>
          <div className="f-end">
            <label className="sort"><span>{t('النوع', 'Type')}</span><AutoSelect name="type" defaultValue={type}><option value="">{t('الكل', 'All')}</option>{Object.keys(DOC_TYPE).map((k) => <option key={k} value={k}>{lbl(DOC_TYPE, k, locale)}</option>)}</AutoSelect></label>
            <label className="sort"><span>{t('تنتهي من', 'Expires from')}</span><input type="date" name="from" defaultValue={from ?? ''} /></label>
            <label className="sort"><span>{t('إلى', 'To')}</span><input type="date" name="to" defaultValue={to ?? ''} /></label>
            <button className="btn small">{t('تطبيق', 'Apply')}</button>
            {filtered && <Link className="link" href={withParams('/documents', {}, { status })}>{t('مسح', 'Clear')}</Link>}
          </div>
        </form>
        {rows.length === 0 ? <Empty title={t('لا وثائق تطابق التصفية', 'No documents match the filter')} /> : (
          <div className="table-wrap"><table className="m-rec" data-testid="doc-table">
            <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('الوثيقة', 'Document')}</th><th>{t('الحالة', 'Status')}</th><th>{t('تاريخ الانتهاء', 'Expiry date')}</th><th /></tr></thead>
            <tbody>{rows.slice(pg.skip, pg.skip + pg.take).map((r) => (
              <tr key={r.key}>
                <td className="m-t"><Link href={`/vehicles/${r.vehicleId}?tab=documents`}><VCode code={r.code} plate={r.plate} /></Link></td>
                <td data-k={t('الوثيقة', 'Document')}>{lbl(DOC_TYPE, r.type, locale)}{r.version && r.version > 1 ? <small className="muted"> · {t(`نسخة ${r.version}`, `v${r.version}`)}</small> : null}</td>
                <td className="m-s"><Badge tone={DOC_STATUS[r.status].tone}>{lbl(DOC_STATUS, r.status, locale)}</Badge></td>
                <td className="small" data-k={t('الانتهاء', 'Expiry')}>{r.expiryDate ? <><DocDate day={r.expiryDate} calendar={r.expiryCalendar} input={r.expiryInput} locale={locale} t={t} />{r.status !== 'VALID' && <div className="tiny">{daysLeftText(r.daysLeft, t)}</div>}</> : <span className="muted">—</span>}</td>
                <td className="small">{manage && <Link className="link" href={`/documents/new?vehicle=${r.vehicleId}&type=${r.type}`}>{r.docId ? t('رفع نسخة جديدة', 'Upload new version') : t('رفع', 'Upload')}</Link>}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </section>
      <Pager p={pg} path="/documents" sp={sp} t={t} />
    </>
  );
}
