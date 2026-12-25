import { flat } from '@/lib/paging';
import { randomUUID } from 'node:crypto';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { ISSUE_TYPE, lbl } from '@/lib/labels';
import { ISSUE_TYPES } from '@/server/issues';
import Link from 'next/link';
import { Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { createIssueAction } from '@/app/actions/issues';

export default async function NewIssue({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('issues.manage')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const vs = (await prisma.vehicle.findMany({ where: { companyId: ctx.user.companyId, archived: false } })).sort(byCode);
  return (
    <>
      <Head title={t('تسجيل بلاغ', 'Log an issue')} crumbs={[{ href: '/issues', label: t('البلاغات', 'Issues') }]} />
      {ctx.perms.has('accidents.manage') && <p className="small muted">{t('للحوادث استخدم قسم الحوادث:', 'For accidents use the Accidents section:')} <Link className="link" href={`/accidents/new${sp.vehicle ? `?vehicle=${Number(sp.vehicle) || ''}` : ''}`}>{t('تسجيل حادث', 'Log accident')}</Link></p>}
      <ActionForm action={createIssueAction} submit={t('تسجيل البلاغ', 'Log issue')} className="card">
        <input type="hidden" name="clientKey" value={randomUUID()} />
        <div className="form-grid">
          <label className="field"><span>{t('السيارة', 'Vehicle')}</span><select name="vehicleId" defaultValue={sp.vehicle ?? ''} required><option value="" disabled>{t('اختر', 'Choose')}</option>{vs.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}</select></label>
          <label className="field"><span>{t('النوع', 'Type')}</span><select name="type" required defaultValue="BREAKDOWN">{ISSUE_TYPES.map((k) => <option key={k} value={k}>{lbl(ISSUE_TYPE, k, locale)}</option>)}</select></label>
          <label className="field full"><span>{t('الوصف', 'Description')}</span><textarea name="description" required minLength={5} maxLength={2000} /></label>
          <label className="check full"><input type="checkbox" name="unusable" /> {t('السيارة لا تصلح للاستخدام (يرسل تنبيهًا للمسؤولين، ولا يغيّر الحالة تلقائيًا)', 'Vehicle is unusable (alerts managers; does not change status automatically)')}</label>
          <label className="field full"><span>{t('صور (اختياري)', 'Photos (optional)')}</span><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
        </div>
      </ActionForm>
    </>
  );
}
