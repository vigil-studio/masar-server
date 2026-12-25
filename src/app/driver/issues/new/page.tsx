import { randomUUID } from 'node:crypto';
import Link from 'next/link';
import { driverCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { ISSUE_TYPE, lbl } from '@/lib/labels';
import { ISSUE_TYPES } from '@/server/issues';
import { ActionForm } from '@/components/ActionForm';
import { createIssueAction } from '@/app/actions/issues';

export default async function NewDriverIssue() {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['ACTIVE', 'RETURN_REQUESTED'] } }, include: { vehicle: true } });
  if (!c || !ctx.perms.has('driver.issues')) {
    return <section className="card"><p>{t('يمكنك رفع بلاغ عن السيارة التي بعهدتك فقط، بعد تأكيد استلامها.', 'You can report issues only for the vehicle in your custody, after confirming pickup.')}</p><Link className="btn" href="/driver">{t('سيارتي', 'My car')}</Link></section>;
  }
  return (
    <>
      <h1>{t('بلاغ عن السيارة', 'Report an issue')} {c.vehicle.code}</h1>
      {ctx.perms.has('driver.accidents') && <p className="small">{t('حصل حادث؟', 'Was it an accident?')} <Link className="link" href="/driver/accidents/new">{t('سجّله من هنا', 'Report it here')}</Link></p>}
      <ActionForm action={createIssueAction} submit={t('إرسال البلاغ', 'Send report')} className="card" submitClass="btn primary block" pending={t('جارٍ الإرسال…', 'Sending…')}>
        <input type="hidden" name="vehicleId" value={c.vehicleId} /><input type="hidden" name="clientKey" value={randomUUID()} />
        <div className="stack">
          <label className="field"><span>{t('نوع المشكلة', 'Problem type')}</span>
            <select name="type" required defaultValue="BREAKDOWN">{ISSUE_TYPES.map((k) => <option key={k} value={k}>{lbl(ISSUE_TYPE, k, locale)}</option>)}</select>
          </label>
          <label className="field"><span>{t('الوصف', 'Description')}</span><textarea name="description" required minLength={5} placeholder={t('ماذا حدث؟ متى؟ أين؟', 'What happened? When? Where?')} /></label>
          <label className="field"><span>{t('صور (اختياري)', 'Photos (optional)')}</span><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp" /></label>
          <label className="check notice warn"><input type="checkbox" name="unusable" /> {t('السيارة لا تصلح للاستخدام الآن', 'The vehicle is not usable now')}</label>
          <p className="tiny muted" style={{ margin: 0 }}>{t('يصل تنبيه للمسؤول فورًا، وهو من يقرر حالة السيارة.', 'Managers are alerted immediately and decide the vehicle status.')}</p>
        </div>
      </ActionForm>
    </>
  );
}
