import Link from 'next/link';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { getSetting } from '@/lib/settings';
import { latestReading } from '@/server/odometer';
import { ChevronDown, TriangleAlert, Wrench } from 'lucide-react';
import { ActionForm } from '@/components/ActionForm';
import { pickupAction, returnRequestAction, driverOdometerAction } from '@/app/actions/custody';

export default async function MyCar() {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const N = nf(locale);
  const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { vehicle: true } });
  if (!c) {
    return (
      <>
        <h1>{t('سيارتي', 'My car')}</h1>
        <section className="panel-x"><div className="empty"><b>{t('لا توجد سيارة بعهدتك الآن', 'No vehicle in your custody now')}</b>
          <p>{t('عندما يعيّن لك المسؤول سيارة، ستظهر هنا لتأكيد استلامها.', 'When a manager assigns you a vehicle, it appears here for you to confirm pickup.')}</p>
          <Link className="btn" href="/driver/issues">{t('بلاغاتي', 'My issues')}</Link></div></section>
      </>
    );
  }
  const [pickupReq, returnReq, staleDays] = await Promise.all([getSetting(cid, 'handover.pickup'), getSetting(cid, 'handover.return'), getSetting(cid, 'odometer.staleDays')]);
  const last = await latestReading(prisma, c.vehicleId);
  const stale = !last || Date.now() - last.at.getTime() > staleDays * 86400_000;
  const HandoverFields = ({ req, min }: { req: { odometer: boolean; fuel: boolean; photos: boolean; notes: boolean }; min?: number }) => (
    <div className="stack">
      <label className="field"><span>{t('قراءة العداد (كم)', 'Odometer (km)')}{req.odometer ? ' *' : ''}</span><input name="odometer" inputMode="numeric" required={req.odometer} placeholder={min != null ? `≥ ${min}` : ''} dir="ltr" /></label>
      <label className="field"><span>{t('مستوى الوقود ٪', 'Fuel level %')}{req.fuel ? ' *' : ''}</span>
        <select name="fuel" required={req.fuel} defaultValue=""><option value="">{t('اختر', 'Choose')}</option>{[0, 25, 50, 75, 100].map((v) => <option key={v} value={v}>{v}%</option>)}</select>
      </label>
      <label className="field"><span>{t('صور', 'Photos')}{req.photos ? ' *' : ''}</span><input type="file" name="photos" multiple accept="image/jpeg,image/png,image/webp" capture="environment" required={req.photos} /></label>
      <label className="field"><span>{t('ملاحظات', 'Notes')}{req.notes ? ' *' : ''}</span><textarea name="notes" required={req.notes} placeholder={t('خدوش، نظافة، أي شيء لاحظته', 'Scratches, cleanliness, anything you noticed')} /></label>
    </div>
  );
  return (
    <>
      <h1>{t('سيارتي', 'My car')}</h1>
      <div className="driver-wrap">
        {/* السيارة ثم الإجراء المناسب لحالتها */}
        <section className={`panel-x d-car cs-${c.status.toLowerCase()}`} aria-labelledby="my-car-t">
          <div className="d-car-top">
            <h2 id="my-car-t">{t('السيارة', 'Vehicle')} <span data-testid="my-car">{c.vehicle.code}</span></h2>
            <span className="d-st"><i className="dot" aria-hidden="true" />{c.status === 'PENDING_PICKUP' ? t('بانتظار استلامك', 'Awaiting your pickup') : c.status === 'RETURN_REQUESTED' ? t('طلب التسليم بانتظار الاعتماد', 'Return awaiting approval') : t('بعهدتك', 'In your custody')}</span>
          </div>
          <p className="d-sub"><bdi>{c.vehicle.make} {c.vehicle.model}</bdi> · <bdi className="vh-plate">{c.vehicle.plate}</bdi>{c.shiftLabel ? ` · ${t('الوردية', 'Shift')}: ${c.shiftLabel}` : ''}</p>
          {c.status === 'RETURN_REQUESTED' && <p className="d-sub">{t('السيارة ما زالت بعهدتك حتى يعتمد المسؤول التسليم.', 'The vehicle is still in your custody until a manager approves.')}</p>}
          {c.status !== 'PENDING_PICKUP' && <Link className="btn primary block d-act" href="/driver/issues/new"><Wrench size={18} strokeWidth={1.75} aria-hidden="true" />{t('رفع بلاغ', 'Report an issue')}</Link>}
          {c.status !== 'PENDING_PICKUP' && ctx.perms.has('driver.accidents') && <Link className="btn block d-act mt-s" href="/driver/accidents/new"><TriangleAlert size={18} strokeWidth={1.75} aria-hidden="true" />{t('تسجيل حادث', 'Report an accident')}</Link>}
        </section>

        {c.status === 'PENDING_PICKUP' && (
          <section className="card">
            <h2>{t('تأكيد الاستلام', 'Confirm pickup')}</h2>
            <p className="muted">{t('بعد التأكيد تصبح السيارة بعهدتك رسميًا.', 'After confirming, the vehicle is officially in your custody.')}</p>
            <ActionForm action={pickupAction} submit={t('أؤكد استلام السيارة', 'I confirm pickup')} submitClass="btn primary block" pending={t('جارٍ الحفظ…', 'Saving…')}>
              <input type="hidden" name="custodyId" value={c.id} />
              <HandoverFields req={pickupReq} min={last?.value} />
            </ActionForm>
          </section>
        )}

        {c.status === 'ACTIVE' && (
          <>
            <section className="card" id="odo">
              <h2>{t('العداد', 'Odometer')}</h2>
              <p className="muted">{last ? <>{t('آخر قراءة', 'Last reading')} <b className="strong">{N.format(last.value)} {t('كم', 'km')}</b> · {fmtTime(last.at, locale)}</> : t('لا قراءة مسجلة بعد.', 'No reading yet.')}</p>
              {stale && <div className="notice warn">{t(`لم يُحدّث العداد منذ أكثر من ${staleDays} أيام. حدّثه الآن.`, `Odometer not updated for over ${staleDays} days. Update it now.`)}</div>}
              <ActionForm action={driverOdometerAction} submit={t('حفظ القراءة', 'Save reading')} submitClass="btn block" resetOnSuccess>
                <label className="field"><span>{t('القراءة الجديدة (كم)', 'New reading (km)')}</span><input name="odometer" inputMode="numeric" required aria-label={t('قراءة العداد', 'Odometer reading')} dir="ltr" /></label>
              </ActionForm>
            </section>
            <details className="panel-x d-fold" id="return">
              <summary><span><b>{t('تسليم السيارة', 'Return the car')}</b><small>{t('تبقى بعهدتك حتى يعتمد المسؤول التسليم.', 'It stays in your custody until a manager approves.')}</small></span><ChevronDown size={18} aria-hidden="true" /></summary>
              <ActionForm action={returnRequestAction} submit={t('إرسال طلب التسليم', 'Send return request')} submitClass="btn block" confirm={t('إرسال طلب التسليم؟', 'Send the return request?')}>
                <input type="hidden" name="custodyId" value={c.id} />
                <HandoverFields req={returnReq} min={last?.value} />
              </ActionForm>
            </details>
          </>
        )}
      </div>
    </>
  );
}
