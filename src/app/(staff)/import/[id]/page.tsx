import { idOf } from '@/lib/paging';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { NotFoundError, ForbiddenError } from '@/lib/errors';
import { SETUP_KIND, lbl } from '@/lib/labels';
import { getSetup, SETUP } from '@/server/setup-import';
import { Badge, Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { commitSetupAction, discardSetupAction } from '@/app/actions/admin';

const SHOW = 200;
export default async function SetupBatch({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  const x = await getSetup(ctx, idOf((await params).id)).catch((e) => { if (e instanceof NotFoundError || e instanceof ForbiddenError) return null; throw e; });
  if (!x) notFound();
  const { t, locale } = await getT();
  const { b, kind, rows, issues } = x, bad = issues.filter((i) => i.type === 'error'), same = issues.filter((i) => i.type === 'exists');
  const next = kind === 'VEHICLES' ? { href: '/vehicles', label: t('عرض السيارات', 'View vehicles') } : kind === 'DRIVERS' ? { href: '/import#passwords', label: t('إصدار كلمات المرور', 'Issue passwords') } : { href: '/custody', label: t('عرض العهد', 'View custody') };
  const list = (title: string, all: typeof issues) => all.length > 0 && (
    <section className="card flush mt">
      <h2>{title} <span className="muted small">({all.length})</span></h2>
      <div className="table-wrap"><table>
        <thead><tr><th className="num">{t('الصف', 'Row')}</th><th>{t('السبب', 'Reason')}</th></tr></thead>
        <tbody>{all.slice(0, SHOW).map((e, i) => <tr key={i}><td className="num">{e.row}</td><td className="small">{locale === 'ar' ? e.ar : e.en}</td></tr>)}</tbody>
      </table></div>
      {all.length > SHOW && <p className="small muted" style={{ padding: '0 18px' }}>{t(`تظهر أول ${SHOW}.`, `Showing the first ${SHOW}.`)}</p>}
    </section>
  );
  return (
    <>
      <Head title={`${lbl(SETUP_KIND, kind, locale)} #${b.id}`} crumbs={[{ href: '/import', label: t('استيراد بيانات البداية', 'Import starter data') }]} sub={<><span className="ltr">{b.fileName}</span> {b.status === 'COMMITTED' ? <Badge tone="ok">{t('معتمدة', 'Committed')}</Badge> : b.status === 'PREVIEW' ? <Badge tone="hot">{t('معاينة، لم يُحفظ شيء بعد', 'Preview, nothing saved yet')}</Badge> : <Badge tone="info">{t('ملغاة', 'Discarded')}</Badge>}</>} />
      <div className="kpis k4">
        <div className="kpi"><div className="label">{t('صفوف الملف', 'File rows')}</div><div className="value">{b.totalRows}</div></div>
        <div className="kpi"><div className="label">{b.status === 'COMMITTED' ? t('أُضيفت', 'Added') : t('ستُضاف', 'To be added')}</div><div className="value">{b.validRows}</div></div>
        <div className="kpi"><div className="label">{t('موجودة، تُتجاوز', 'Existing, skipped')}</div><div className="value">{b.existingRows}</div></div>
        <div className="kpi"><div className="label">{t('مرفوضة', 'Rejected')}</div><div className="value">{b.errorRows}</div></div>
      </div>
      {b.status === 'COMMITTED' && <div className="row mt-s"><Link className="btn primary" href={next.href}>{next.label}</Link></div>}
      {b.status === 'PREVIEW' && (
        <section className="card mt">
          <h2>{t('اعتماد الاستيراد', 'Confirm import')}</h2>
          {b.errorRows > 0 && <div className="notice warn small">{t('الأفضل تصحيح الصفوف المرفوضة وإعادة رفع الملف كاملًا، فما أُضيف سابقًا لا يتكرر.', 'Best to fix the rejected rows and upload the whole file again; records already added are not duplicated.')}</div>}
          <div className="row mt-s">
            {b.validRows > 0 && <ActionForm action={commitSetupAction} submit={t(`إضافة ${b.validRows} سجل`, `Add ${b.validRows} record(s)`)} submitClass="btn primary">
              <input type="hidden" name="id" value={b.id} />
              {b.errorRows > 0 && <label className="check small"><input type="checkbox" name="acceptRejected" required /> {t('أفهم أن الصفوف المرفوضة لن تُضاف', 'I understand rejected rows will not be added')}</label>}
            </ActionForm>}
            <ActionForm action={discardSetupAction} submit={t('إلغاء المعاينة', 'Discard preview')} submitClass="btn"><input type="hidden" name="id" value={b.id} /></ActionForm>
          </div>
        </section>
      )}
      {list(t('الصفوف المرفوضة', 'Rejected rows'), bad)}
      {rows.length > 0 && (
        <section className="card flush mt">
          <h2>{t('ستُضاف', 'To be added')} <span className="muted small">({rows.length})</span></h2>
          <div className="table-wrap"><table>
            <thead><tr><th className="num">{t('الصف', 'Row')}</th>{SETUP[kind].cols.map((c) => <th key={c}><bdi>{c}</bdi></th>)}</tr></thead>
            <tbody>{rows.slice(0, SHOW).map((r) => <tr key={r.row}><td className="num">{r.row}</td>{r.v.map((c, i) => <td key={i} className="small"><bdi>{c}</bdi></td>)}</tr>)}</tbody>
          </table></div>
          {rows.length > SHOW && <p className="small muted" style={{ padding: '0 18px' }}>{t(`تظهر أول ${SHOW}، وتُضاف كلها.`, `Showing the first ${SHOW}; all will be added.`)}</p>}
        </section>
      )}
      {list(t('موجودة مسبقًا', 'Already registered'), same)}
    </>
  );
}
