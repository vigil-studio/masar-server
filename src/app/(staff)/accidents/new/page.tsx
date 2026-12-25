import { flat } from '@/lib/paging';
import { randomUUID } from 'crypto';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { toRiyadhLocalInput } from '@/lib/time';
import { Head } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { createAccidentAction } from '@/app/actions/fleet';

export default async function NewAccident({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('accidents.manage')) notFound();
  const { t } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const vs = (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false }, select: { id: true, code: true, plate: true } })).sort(byCode);
  // تحويل بلاغ قديم من نوع «حادث» إلى سجل حادث مرتبط به
  const issue = Number(sp.issue) > 0 ? await prisma.issue.findFirst({ where: { id: Number(sp.issue), companyId: cid, accidentId: null }, include: { vehicle: true } }) : null;
  return (
    <>
      <Head title={t('تسجيل حادث', 'Log an accident')} crumbs={[{ href: '/accidents', label: t('الحوادث', 'Accidents') }]} sub={t('المندوب والعهدة يُقرآن من سجل العهد لوقت الحادث.', 'Driver and custody are read from the custody log for the accident time.')} />
      {issue && <div className="notice">{t(`سيُربط الحادث بالبلاغ #${issue.number}، وتبقى مصاريف البلاغ ومرفقاته في مكانها دون تكرار.`, `The accident will be linked to issue #${issue.number}; its expenses and files stay where they are, not duplicated.`)}</div>}
      <ActionForm action={createAccidentAction} submit={t('تسجيل الحادث', 'Log accident')} pending={t('جارٍ الحفظ…', 'Saving…')} className="card">
        <input type="hidden" name="clientKey" value={randomUUID()} />
        {issue && <><input type="hidden" name="issueId" value={issue.id} /><input type="hidden" name="vehicleId" value={issue.vehicleId} /></>}
        <div className="form-grid">
          <label className="field"><span>{t('السيارة', 'Vehicle')} *</span>{issue ? <input value={`${issue.vehicle.code} — ${issue.vehicle.plate}`} readOnly /> : <select name="vehicleId" defaultValue={sp.vehicle ?? ''} required><option value="" disabled>{t('اختر', 'Choose')}</option>{vs.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}</select>}</label>
          <label className="field"><span>{t('تاريخ الحادث ووقته', 'Accident date and time')} *</span><input type="datetime-local" name="occurredAt" max={toRiyadhLocalInput(new Date())} defaultValue={issue ? toRiyadhLocalInput(issue.createdAt) : ''} required /></label>
          <label className="field full"><span>{t('المكان', 'Place')} *</span><input name="place" required minLength={3} maxLength={300} placeholder={t('الحي، الشارع، أقرب معلم', 'District, street, nearest landmark')} /></label>
          <label className="field full"><span>{t('الوصف', 'Description')} *</span><textarea name="description" required minLength={5} maxLength={2000} defaultValue={issue?.description ?? ''} /></label>
          <label className="field"><span>{t('رقم التقرير أو المرجع الخارجي', 'External report or reference no.')}</span><input name="externalRef" maxLength={80} dir="ltr" /></label>
          <label className="field"><span>{t('الجهة المصدرة للتقرير', 'Issued by')}</span><input name="externalBy" maxLength={80} /></label>
          <label className="check full"><input type="checkbox" name="unusable" defaultChecked={issue?.unusable} /> {t('السيارة لا تصلح للاستخدام (يصل تنبيه، ولا تتغير حالة السيارة تلقائيًا)', 'Vehicle is unusable (sends an alert; the vehicle status does not change automatically)')}</label>
          <label className="field full"><span>{t('صور ومستندات', 'Photos and documents')}</span><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /><small className="muted">{t('صور أو PDF، حتى 8 ميجابايت للملف. المستندات محفوظة يدويًا ولا يوجد ربط مع جهات خارجية.', 'Images or PDF, up to 8 MB each. Files are stored manually; there is no link to outside bodies.')}</small></label>
        </div>
      </ActionForm>
    </>
  );
}
