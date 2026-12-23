import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { SETUP_KIND, lbl } from '@/lib/labels';
import { countWaiting, setupKinds, MAX_SETUP_ROWS, PASSWORD_BATCH } from '@/server/setup-import';
import { Badge, Empty, Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { IssuePasswords } from '@/components/IssuePasswords';
import { issuePasswordsAction, previewSetupAction } from '@/app/actions/admin';

export default async function SetupImports() {
  const ctx = await staffCtx(), kinds = setupKinds(ctx);
  if (!kinds.length) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const batches = await prisma.setupImport.findMany({ where: { companyId: cid, kind: { in: kinds }, status: { in: ['PREVIEW', 'COMMITTED'] } }, orderBy: { id: 'desc' }, take: 30 });
  const by = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(batches.map((b) => b.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const canUsers = kinds.includes('DRIVERS'), waiting = canUsers ? await countWaiting(ctx) : 0;
  return (
    <>
      <Head title={t('استيراد بيانات البداية', 'Import starter data')} sub={t('السيارات أولًا، ثم المناديب، ثم العهد السابقة. ترى النتيجة قبل الحفظ، والسجلات الموجودة لا تتكرر ولا تتغير.', 'Vehicles first, then drivers, then past custody. You see the result before saving; existing records are neither duplicated nor changed.')} />
      <div className="grid g-side">
        <div className="stack">
          <section className="card">
            <h2>{t('رفع ملف', 'Upload a file')}</h2>
            <ActionForm action={previewSetupAction} submit={t('رفع ومعاينة', 'Upload and preview')} pending={t('جارٍ الفحص…', 'Checking…')}>
              <div className="form-grid">
                <label className="field"><span>{t('محتوى الملف', 'File content')}</span><select name="kind" required>{kinds.map((k) => <option key={k} value={k}>{lbl(SETUP_KIND, k, locale)}</option>)}</select></label>
                <label className="field"><span>{t('الملف (CSV أو Excel)', 'File (CSV or Excel)')}</span><input type="file" name="file" accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" required /><small>{t(`حتى ${MAX_SETUP_ROWS} صف في الملف.`, `Up to ${MAX_SETUP_ROWS} rows per file.`)}</small></label>
              </div>
            </ActionForm>
          </section>
          {canUsers && (
            <section className="card" id="passwords">
              <h2>{t('كلمات مرور المناديب', 'Driver passwords')}</h2>
              <p className="small">{waiting ? t(`${waiting} حساب مستورد بلا كلمة مرور، ولا يستطيع الدخول. أصدرها وقت التسليم، حتى ${PASSWORD_BATCH} في كل مرة.`, `${waiting} imported account(s) have no password and cannot sign in. Issue them at hand-over, up to ${PASSWORD_BATCH} at a time.`) : t('لا توجد حسابات مستوردة بانتظار كلمة مرور.', 'No imported accounts are waiting for a password.')}</p>
              <IssuePasswords action={issuePasswordsAction} waiting={waiting} l={{ submit: t('إصدار كلمات المرور', 'Issue passwords'), pending: t('جارٍ الإصدار…', 'Issuing…'), warn: t('تظهر الآن فقط. نزّلها وسلّم كل مندوب كلمته وحده، ثم احذف الملف. سيغيّرها عند أول دخول.', 'Shown now only. Download them, give each driver only their own, then delete the file. They must change it at first sign-in.'), download: t('تنزيل القائمة', 'Download list'), code: t('رقم المندوب', 'Driver ID'), name: t('الاسم', 'Name'), phone: t('الجوال', 'Mobile'), password: t('كلمة المرور المؤقتة', 'Temporary password') }} />
            </section>
          )}
          <section className="card flush">
            <h2>{t('الدفعات', 'Batches')}</h2>
            {batches.length === 0 ? <Empty title={t('لم يُستورد شيء بعد', 'Nothing imported yet')} /> : <div className="table-wrap"><table>
              <thead><tr><th>#</th><th>{t('المحتوى', 'Content')}</th><th className="num">{t('جديدة', 'New')}</th><th className="num">{t('موجودة', 'Existing')}</th><th className="num">{t('مرفوضة', 'Rejected')}</th><th>{t('الحالة', 'Status')}</th><th className="hide-m">{t('بواسطة', 'By')}</th></tr></thead>
              <tbody>{batches.map((b) => (
                <tr key={b.id}>
                  <td><Link className="rowlink" href={`/import/${b.id}`}>#{b.id}</Link></td>
                  <td className="small">{lbl(SETUP_KIND, b.kind, locale)}<div className="tiny muted ltr">{b.fileName}</div></td>
                  <td className="num">{b.validRows}</td><td className="num">{b.existingRows}</td><td className="num">{b.errorRows}</td>
                  <td>{b.status === 'COMMITTED' ? <Badge tone="ok">{t('معتمدة', 'Committed')}</Badge> : <Badge tone="hot">{t('معاينة', 'Preview')}</Badge>}</td>
                  <td className="small hide-m">{by.get(b.createdById)}<div className="tiny muted">{fmtTime(b.createdAt, locale)}</div></td>
                </tr>))}</tbody>
            </table></div>}
          </section>
        </div>
        <aside className="stack">
          {kinds.map((k) => (
            <section className="card" key={k}>
              <h2>{t('قالب', 'Template')}: {lbl(SETUP_KIND, k, locale)}</h2>
              <div className="stack">
                <a className="btn" href={`/api/import/template?kind=${k}&format=xlsx&example=1`} download>{t('Excel مع مثال', 'Excel with example')}</a>
                <a className="btn small" href={`/api/import/template?kind=${k}&format=xlsx`} download>{t('Excel فارغ', 'Empty Excel')}</a>
                <a className="btn small" href={`/api/import/template?kind=${k}&format=csv`} download>{t('CSV فارغ', 'Empty CSV')}</a>
              </div>
            </section>
          ))}
        </aside>
      </div>
    </>
  );
}
