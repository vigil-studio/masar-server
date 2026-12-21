import Link from 'next/link';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime, nf } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { getSetting } from '@/lib/settings';
import { latestReading } from '@/server/odometer';
import { Badge } from '@/components/ui';
import { CarSide } from '@/components/brand';
import { Gauge, History, Undo2, Wrench } from 'lucide-react';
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
      <div className="drv-car" style={{ textAlign: 'center' }}>
        <div className="big" aria-hidden="true">—</div>
        <h1 style={{ fontSize: 20 }}>{t('لا توجد سيارة بعهدتك الآن', 'No vehicle in your custody now')}</h1>
        <p className="muted small">{t('عندما يعيّن لك المسؤول سيارة، ستظهر هنا لتأكيد استلامها.', 'When a manager assigns you a vehicle, it appears here for you to confirm pickup.')}</p>
        <Link className="btn" href="/driver/issues">{t('بلاغاتي', 'My issues')}</Link>
      </div>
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
      <section className="drv-car" aria-labelledby="my-car-t">
        <div className="drv-car-top">
          <h1 id="my-car-t" className="small" style={{ margin: 0, fontWeight: 600 }}>{t('سيارتي', 'My car')}</h1>
          {c.status === 'PENDING_PICKUP' ? <Badge tone="info">{t('بانتظار تأكيد الاستلام', 'Awaiting your pickup')}</Badge> : c.status === 'RETURN_REQUESTED' ? <Badge tone="warn">{t('طلب التسليم بانتظار الاعتماد', 'Return awaiting approval')}</Badge> : <Badge tone="hot">{t('بعهدتك', 'In your custody')}</Badge>}
        </div>
        <div className="drv-car-id">
          <b className="big" data-testid="my-car">{c.vehicle.code}</b>
          <div><span className="plate-tag">{c.vehicle.plate}</span><small>{c.vehicle.make} {c.vehicle.model}{c.shiftLabel ? ` · ${t('الوردية', 'Shift')}: ${c.shiftLabel}` : ''}</small></div>
        </div>
        <CarSide label={t('رسم توضيحي لسيارة صغيرة', 'Illustration of a small car')} />
        <p className="drv-odo" style={{ margin: 0 }}><Gauge size={16} aria-hidden="true" />{t('آخر قراءة', 'Last reading')} <b className="ltr">{last ? `${N.format(last.value)} ${t('كم', 'km')}` : '—'}</b>{last && <span>· {fmtTime(last.at, locale)}</span>}</p>
      </section>

      {c.status === 'ACTIVE' && (
        <div className="drv-actions">
          <a className="drv-act" href="#odo"><Gauge size={22} aria-hidden="true" />{t('تحديث العداد', 'Update odometer')}</a>
          <Link className="drv-act primary" href="/driver/issues/new"><Wrench size={22} aria-hidden="true" />{t('رفع بلاغ', 'Report an issue')}</Link>
          <a className="drv-act" href="#return"><Undo2 size={22} aria-hidden="true" />{t('طلب تسليم السيارة', 'Request return')}</a>
          <Link className="drv-act" href="/driver/issues"><History size={22} aria-hidden="true" />{t('بلاغاتي', 'My reports')}</Link>
        </div>
      )}

      {c.status === 'PENDING_PICKUP' && (
        <section className="drv-card">
          <h2>{t('تأكيد الاستلام', 'Confirm pickup')}</h2>
          <p className="small muted">{t('بعد التأكيد تصبح السيارة بعهدتك رسميًا.', 'After confirming, the vehicle is officially in your custody.')}</p>
          <ActionForm action={pickupAction} submit={t('أؤكد استلام السيارة', 'I confirm pickup')} submitClass="btn primary block" pending={t('جارٍ الحفظ…', 'Saving…')}>
            <input type="hidden" name="custodyId" value={c.id} />
            <HandoverFields req={pickupReq} min={last?.value} />
          </ActionForm>
        </section>
      )}

      {c.status === 'ACTIVE' && (
        <>
          {stale && <div className="notice warn mt">{t(`لم يُحدّث العداد منذ أكثر من ${staleDays} أيام. حدّثه الآن.`, `Odometer not updated for over ${staleDays} days. Update it now.`)}</div>}
          <section className="drv-card" id="odo">
            <h2>{t('تحديث العداد', 'Update odometer')}</h2>
            <ActionForm action={driverOdometerAction} submit={t('حفظ القراءة', 'Save reading')} submitClass="btn block" resetOnSuccess>
              <input name="odometer" inputMode="numeric" required placeholder={last ? `≥ ${last.value}` : ''} aria-label={t('قراءة العداد', 'Odometer reading')} dir="ltr" />
            </ActionForm>
          </section>
          <section className="drv-card" id="return">
            <h2>{t('طلب تسليم السيارة', 'Request to return the vehicle')}</h2>
            <p className="small muted">{t('تبقى السيارة بعهدتك حتى يعتمد المسؤول التسليم.', 'The vehicle stays in your custody until a manager approves the return.')}</p>
            <ActionForm action={returnRequestAction} submit={t('إرسال طلب التسليم', 'Send return request')} submitClass="btn block" confirm={t('إرسال طلب التسليم؟', 'Send the return request?')}>
              <input type="hidden" name="custodyId" value={c.id} />
              <HandoverFields req={returnReq} min={last?.value} />
            </ActionForm>
          </section>
        </>
      )}

      {c.status === 'RETURN_REQUESTED' && (
        <>
          <div className="notice info mt">{t('أُرسل طلب التسليم. السيارة ما زالت بعهدتك حتى يعتمده المسؤول.', 'Return requested. The vehicle is still in your custody until a manager approves.')}</div>
          <div className="drv-actions"><Link className="btn" href="/driver/issues/new">{t('رفع بلاغ عن السيارة', 'Report a vehicle issue')}</Link></div>
        </>
      )}
    </>
  );
}
