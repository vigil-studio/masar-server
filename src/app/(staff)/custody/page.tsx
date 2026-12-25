import { HandoverPhotos } from '@/components/Attachments';
import { custodyPhotos } from '@/server/files';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { getSetting } from '@/lib/settings';
import { CUSTODY_STATUS, lbl } from '@/lib/labels';
import { Badge, Empty, Head, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { assignAction, pickupAction, approveReturnAction, rejectReturnAction, returnRequestAction, cancelAssignAction } from '@/app/actions/custody';

export default async function CustodyPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('custody.manage')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const open = await prisma.custody.findMany({ where: { vehicle: { companyId: cid }, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { vehicle: true, driver: true }, orderBy: { assignedAt: 'desc' } });
  const busyV = new Set(open.map((c) => c.vehicleId)), busyD = new Set(open.map((c) => c.driverId));
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false } })).sort(byCode);
  const drivers = await prisma.user.findMany({ where: { companyId: cid, active: true, role: { kind: 'DRIVER' } }, orderBy: { name: 'asc' } });
  const freeV = vehicles.filter((v) => !busyV.has(v.id) && v.opStatus === 'ACTIVE');
  const blockedV = vehicles.filter((v) => !busyV.has(v.id) && v.opStatus !== 'ACTIVE');
  const freeD = drivers.filter((d) => !busyD.has(d.id));
  const pickupReq = await getSetting(cid, 'handover.pickup'), returnReq = await getSetting(cid, 'handover.return');
  const closed = await prisma.custody.findMany({ where: { vehicle: { companyId: cid }, status: { in: ['CLOSED', 'CANCELLED'] } }, include: { vehicle: true, driver: true }, orderBy: { assignedAt: 'desc' }, take: 20 });
  const photos = await custodyPhotos(ctx, open.filter((c) => c.status !== 'PENDING_PICKUP'));
  const q = (sp.q ?? '').trim().slice(0, 60).toLowerCase();
  const match = (c: (typeof open)[number]) => !q || `${c.vehicle.code} ${c.vehicle.plate} ${c.driver.name} ${c.driver.driverCode ?? ''}`.toLowerCase().includes(q);
  const groups = [
    ['RETURN_REQUESTED', t('طلبات تسليم بانتظار اعتمادك', 'Return requests awaiting you')],
    ['PENDING_PICKUP', t('تعيينات بانتظار توثيق الاستلام', 'Assignments awaiting pickup')],
    ['ACTIVE', t('عهد فعلية', 'Active custody')],
  ] as const;
  return (
    <>
      <Head title={t('العهد والتسليم', 'Custody & handover')} sub={t('العهدة لا تصبح فعلية قبل توثيق الاستلام، وتبقى مفتوحة حتى اعتماد التسليم.', 'Custody becomes active only after documented pickup and stays open until the return is approved.')} />
      <div className="grid g-side">
        <div className="stack">
          {(open.length > 20 || q) && <form method="get" className="row" role="search"><input type="search" name="q" defaultValue={sp.q ?? ''} placeholder={t('سيارة أو مندوب', 'Vehicle or driver')} aria-label={t('بحث في العهد', 'Search custody')} style={{ maxWidth: 320 }} /><button className="btn small">{t('بحث', 'Search')}</button></form>}
          {groups.map(([st, title]) => {
            const found = open.filter((c) => c.status === st && match(c));
            const key = st === 'ACTIVE' ? 'pa' : st === 'PENDING_PICKUP' ? 'pp' : 'pr';
            const pg = paging(sp, found.length, 25, key), list = found.slice(pg.skip, pg.skip + pg.take);
            return (
              <section className="panel-x lst" key={st}>
                <div className="px-h"><h2>{title} <span className="px-sub">{found.length}</span></h2></div>
                {list.length === 0 ? <p className="px-empty">{t('لا يوجد.', 'None.')}</p> : (
                  <div>
                    {list.map((c) => (
                      <div key={c.id} className="item" id={`c${c.id}`}>
                        <div>
                          <div className="row"><Link href={`/vehicles/${c.vehicleId}?tab=custody`}><VCode code={c.vehicle.code} plate={c.vehicle.plate} /></Link> <b>{c.driver.name}</b> <span className="muted tiny">{c.driver.driverCode}</span></div>
                          <div className="small muted mt-s">
                            <Badge tone={CUSTODY_STATUS[c.status].tone}>{lbl(CUSTODY_STATUS, c.status, locale)}</Badge>{' '}
                            {c.startAt ? `${t('منذ', 'since')} ${fmtTime(c.startAt, locale)}` : `${t('عُيّنت', 'assigned')} ${fmtTime(c.assignedAt, locale)}`}
                            {c.shiftLabel && ` · ${t('وردية', 'shift')}: ${c.shiftLabel}`}
                          </div>
                          {c.status === 'RETURN_REQUESTED' && (
                            <div className="small mt-s">{t('عند التسليم', 'At return')}: {t('العداد', 'odometer')} <b className="num">{c.returnOdometer?.toLocaleString('en-US') ?? '—'}</b> · {t('الوقود', 'fuel')} <b>{c.returnFuel ?? '—'}%</b>{c.returnNotes && <> · {c.returnNotes}</>}</div>
                          )}
                          <HandoverPhotos list={photos.get(c.id)} t={t} />
                        </div>
                        <div style={{ minWidth: 260 }}>
                          {c.status === 'RETURN_REQUESTED' && (
                            <>
                              <ActionForm action={approveReturnAction} submit={t('اعتماد التسليم', 'Approve return')}>
                                <input type="hidden" name="custodyId" value={c.id} /><input type="hidden" name="requestedAt" value={c.returnRequestedAt?.toISOString() ?? ''} />
                                <input name="note" placeholder={t('ملاحظة (اختياري)', 'Note (optional)')} aria-label={t('ملاحظة', 'Note')} />
                              </ActionForm>
                              <details className="mt-s">
                                <summary className="btn small">{t('السيارة لم تُسلَّم؟ ارفض الطلب', 'Car not returned? Reject the request')}</summary>
                                <ActionForm action={rejectReturnAction} submit={t('رفض الطلب وإبقاء العهدة', 'Reject and keep custody')} submitClass="btn small danger" className="mt-s">
                                  <input type="hidden" name="custodyId" value={c.id} /><input type="hidden" name="requestedAt" value={c.returnRequestedAt?.toISOString() ?? ''} />
                                  <input name="reason" placeholder={t('السبب (يصل للمندوب)', 'Reason (sent to the driver)')} aria-label={t('سبب الرفض', 'Reason')} required minLength={3} />
                                </ActionForm>
                              </details>
                            </>
                          )}
                          {c.status === 'ACTIVE' && (
                            <details>
                              <summary className="btn small">{t('تسجيل التسليم بالنيابة', 'Record return on behalf')}</summary>
                              <ActionForm action={returnRequestAction} submit={t('تسجيل التسليم', 'Record return')} className="mt-s">
                                <input type="hidden" name="custodyId" value={c.id} />
                                <div className="stack">
                                  <label className="field"><span>{t('العداد (كم)', 'Odometer (km)')}{returnReq.odometer ? ' *' : ''}</span><input name="odometer" inputMode="numeric" required={returnReq.odometer} /></label>
                                  <label className="field"><span>{t('الوقود ٪', 'Fuel %')}{returnReq.fuel ? ' *' : ''}</span><input name="fuel" inputMode="numeric" required={returnReq.fuel} /></label>
                                  <label className="field"><span>{t('ملاحظات', 'Notes')}{returnReq.notes ? ' *' : ''}</span><input name="notes" required={returnReq.notes} /></label>
                                  <label className="field"><span>{t('صور', 'Photos')}{returnReq.photos ? ' *' : ''}</span><input type="file" name="photos" multiple accept="image/*" /></label>
                                  <p className="tiny muted" style={{ margin: 0 }}>{t('للمندوب الذي لا يستطيع تسجيل التسليم بنفسه. يُسجَّل باسمك بالنيابة عنه، ثم تعتمده لإغلاق العهدة.', 'For a driver who cannot record the return himself. It is recorded under your name on his behalf; then approve it to close the custody.')}</p>
                                </div>
                              </ActionForm>
                            </details>
                          )}
                          {c.status === 'PENDING_PICKUP' && (
                            <details>
                              <summary className="btn small">{t('توثيق الاستلام بالنيابة', 'Document pickup on behalf')}</summary>
                              <ActionForm action={pickupAction} submit={t('توثيق الاستلام', 'Document pickup')} className="mt-s">
                                <input type="hidden" name="custodyId" value={c.id} />
                                <div className="stack">
                                  <label className="field"><span>{t('العداد (كم)', 'Odometer (km)')}{pickupReq.odometer ? ' *' : ''}</span><input name="odometer" inputMode="numeric" required={pickupReq.odometer} /></label>
                                  <label className="field"><span>{t('الوقود ٪', 'Fuel %')}{pickupReq.fuel ? ' *' : ''}</span><input name="fuel" inputMode="numeric" required={pickupReq.fuel} /></label>
                                  <label className="field"><span>{t('ملاحظات', 'Notes')}</span><input name="notes" required={pickupReq.notes} /></label>
                                  <label className="field"><span>{t('صور', 'Photos')}{pickupReq.photos ? ' *' : ''}</span><input type="file" name="photos" multiple accept="image/*" /></label>
                                  <p className="tiny muted" style={{ margin: 0 }}>{t('سيُسجّل أنه إجراء بالنيابة عن المندوب مع اسمك.', 'It will be recorded as done on behalf of the driver, with your name.')}</p>
                                </div>
                              </ActionForm>
                              <ActionForm action={cancelAssignAction} submit={t('إلغاء التعيين', 'Cancel assignment')} submitClass="btn small danger" className="mt-s">
                                <input type="hidden" name="custodyId" value={c.id} />
                                <input name="reason" placeholder={t('سبب الإلغاء', 'Reason')} aria-label={t('سبب الإلغاء', 'Reason')} required />
                              </ActionForm>
                            </details>
                          )}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
                <Pager p={pg} path="/custody" sp={sp} t={t} k={key} />
              </section>
            );
          })}
          <section className="card flush">
            <h2>{t('آخر العهد المغلقة', 'Recently closed')}</h2>
            {closed.length === 0 ? <Empty title={t('لا يوجد', 'None')} /> : <div className="table-wrap"><table className="m-rec">
              <thead><tr><th>{t('السيارة', 'Vehicle')}</th><th>{t('المندوب', 'Driver')}</th><th>{t('من', 'From')}</th><th>{t('إلى', 'To')}</th><th>{t('الحالة', 'Status')}</th></tr></thead>
              <tbody>{closed.map((c) => <tr key={c.id}><td className="m-t"><VCode code={c.vehicle.code} /></td><td className="nowrap" data-k={t('المندوب', 'Driver')}>{c.driver.name}{c.shiftLabel && <span className="muted tiny"> · {c.shiftLabel}</span>}</td><td className="small nowrap" data-k={t('الاستلام', 'Pickup')}>{c.startAt ? fmtTime(c.startAt, locale) : '—'}</td><td className="small nowrap" data-k={t('التسليم', 'Return')}>{c.endAt ? fmtTime(c.endAt, locale) : '—'}</td><td className="m-s"><Badge tone={CUSTODY_STATUS[c.status].tone}>{lbl(CUSTODY_STATUS, c.status, locale)}</Badge></td></tr>)}</tbody>
            </table></div>}
          </section>
        </div>
        <aside className="stack">
          <section className="card">
            <h2>{t('تعيين سيارة', 'Assign a vehicle')}</h2>
            {freeV.length === 0 || freeD.length === 0 ? (
              <p className="small muted">{freeV.length === 0 ? t('لا توجد سيارة جاهزة بلا عهدة.', 'No ready vehicle without custody.') : t('كل المناديب لديهم عهدة.', 'All drivers have custody.')}</p>
            ) : (
              <ActionForm action={assignAction} submit={t('تعيين', 'Assign')}>
                <div className="stack">
                  <label className="field"><span>{t('السيارة', 'Vehicle')}</span>
                    <select name="vehicleId" defaultValue={sp.vehicle ?? ''} required>
                      <option value="" disabled>{t('اختر', 'Choose')}</option>
                      {freeV.map((v) => <option key={v.id} value={v.id}>{v.code} — {v.plate}</option>)}
                    </select>
                  </label>
                  <label className="field"><span>{t('المندوب', 'Driver')}</span>
                    <select name="driverId" defaultValue="" required>
                      <option value="" disabled>{t('اختر', 'Choose')}</option>
                      {freeD.map((d) => <option key={d.id} value={d.id}>{d.name} ({d.driverCode})</option>)}
                    </select>
                  </label>
                  <label className="field"><span>{t('الوردية (اختياري)', 'Shift (optional)')}</span><input name="shift" placeholder={t('مثال: صباحية', 'e.g. Morning')} /></label>
                </div>
              </ActionForm>
            )}
            {blockedV.length > 0 && <p className="tiny muted mt-s">{t('غير متاحة للإسناد (متوقفة أو غير جاهزة):', 'Not assignable (stopped or not ready):')} {blockedV.map((v) => v.code).join('، ')}</p>}
          </section>
        </aside>
      </div>
    </>
  );
}
