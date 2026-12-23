import { randomUUID } from 'crypto';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { driverCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { toRiyadhLocalInput } from '@/lib/time';
import { ActionForm } from '@/components/ActionForm';
import { createAccidentAction } from '@/app/actions/fleet';

export default async function NewDriverAccident() {
  const ctx = await driverCtx();
  if (!ctx.perms.has('driver.accidents')) notFound();
  const { t } = await getT();
  const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['ACTIVE', 'RETURN_REQUESTED'] } }, include: { vehicle: true } });
  if (!c) return <section className="card"><p>{t('يمكنك تسجيل حادث للسيارة التي بعهدتك فقط، بعد تأكيد استلامها. إذا حصل الحادث قبل التسليم تواصل مع المسؤول.', 'You can report an accident only for the vehicle in your custody, after confirming pickup. If it happened before a return, contact your supervisor.')}</p><Link className="btn" href="/driver">{t('سيارتي', 'My car')}</Link></section>;
  const now = toRiyadhLocalInput(new Date());
  return (
    <>
      <h1>{t('تسجيل حادث للسيارة', 'Report an accident:')} {c.vehicle.code}</h1>
      <div className="notice">{t('سلامتك أولًا. هذا تسجيل داخلي للشركة، ولا يغني عن إبلاغ الجهات المختصة.', 'Your safety first. This is an internal company record and does not replace notifying the authorities.')}</div>
      <ActionForm action={createAccidentAction} submit={t('إرسال الحادث', 'Send accident report')} className="card" submitClass="btn primary block" pending={t('جارٍ الإرسال…', 'Sending…')}>
        <input type="hidden" name="clientKey" value={randomUUID()} /><input type="hidden" name="vehicleId" value={c.vehicleId} />
        <div className="stack">
          <label className="field"><span>{t('متى حصل؟', 'When did it happen?')} *</span><input type="datetime-local" name="occurredAt" required defaultValue={now} max={now} /></label>
          <label className="field"><span>{t('أين؟', 'Where?')} *</span><input name="place" required minLength={3} maxLength={300} placeholder={t('الحي، الشارع، أقرب معلم', 'District, street, nearest landmark')} /></label>
          <label className="field"><span>{t('ماذا حدث؟', 'What happened?')} *</span><textarea name="description" required minLength={5} maxLength={2000} /></label>
          <label className="field"><span>{t('صور الحادث والمستندات', 'Accident photos and documents')}</span><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
          <label className="field"><span>{t('رقم التقرير الخارجي (إن وجد)', 'External report no. (if any)')}</span><input name="externalRef" maxLength={80} dir="ltr" /></label>
          <label className="check notice warn"><input type="checkbox" name="unusable" /> {t('السيارة لا تصلح للاستخدام الآن', 'The vehicle is not usable now')}</label>
        </div>
      </ActionForm>
    </>
  );
}
