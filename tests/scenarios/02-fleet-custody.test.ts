import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { archiveVehicle, createVehicle, setOpStatus, updateVehicle } from '@/server/vehicles';
import { approveReturn, assignVehicle, cancelAssignment, confirmPickup, requestReturn } from '@/server/custody';
import { addManualReading, correctReading, driverReading, latestReading } from '@/server/odometer';
import { saveSetting } from '@/server/admin';
import { setUserActive } from '@/server/users';
import { contract, freshDriver, freshVehicle, inCustody, no, ops, owner, uid } from './kit';

const car = (o: object = {}) => ({ code: uid('').slice(-10), plate: uid('P').slice(-12), make: 'سيدان', model: 'صغيرة', year: 2024, ownership: 'RENTED', ...o });
const H = { odometer: 1000, fuel: 50 };
const status = async (id: number) => (await prisma.vehicle.findUniqueOrThrow({ where: { id } })).opStatus;

describe('إضافة السيارات', () => {
  it('سيارة صحيحة تُضاف نشطة ويُسجّل من أضافها', async () => {
    const o = await ops(), v = await createVehicle(o, car()); expect(await status(v.id)).toBe('ACTIVE');
    expect((await prisma.auditLog.findFirstOrThrow({ where: { entity: 'vehicle', entityId: v.id, action: 'vehicle.create' } })).actorId).toBe(o.user.id);
  });
  it.each<[string, object]>([
    ['رقم فارغ', { code: '' }], ['رقم أطول من 12', { code: '1234567890123' }], ['رقم فيه مسافة', { code: '1 2' }], ['لوحة من حرفين', { plate: 'أب' }], ['بلا موديل', { model: ' ' }],
    ['سنة 1989', { year: 1989 }], ['سنة 2036', { year: 2036 }], ['سنة نصية', { year: 'abc' }], ['ملكية غير معروفة', { ownership: 'LEASED' }],
  ])('مرفوض: %s', async (_n, bad) => { await no(createVehicle(await ops(), car(bad) as never)); });
  it('رقم مكرر أو لوحة مكررة', async () => {
    const o = await ops(), a = car(); await createVehicle(o, a);
    await no(createVehicle(o, car({ code: a.code })), /مستخدمة/); await no(createVehicle(o, car({ plate: a.plate })), /مستخدمة/);
  });
  it('اللوحة نفسها بمسافات زائدة تُعد مكررة', async () => { const o = await ops(), k = uid('').slice(-6); await createVehicle(o, car({ plate: `أ ب ${k}` })); await no(createVehicle(o, car({ plate: ` أ  ب  ${k} ` })), /مستخدمة/); });
});

describe('تعديل السيارة وحالتها', () => {
  it('لا تأخذ رقم سيارة أخرى', async () => { const o = await ops(), a = await freshVehicle(), b = await freshVehicle(); await no(updateVehicle(o, a.id, car({ code: b.code })), /مستخدمة/); });
  it('التعديل يحفظ القيمة السابقة في السجل', async () => {
    const o = await ops(), a = await freshVehicle(); await updateVehicle(o, a.id, car({ code: a.code, model: 'جديد' }));
    expect(JSON.parse((await prisma.auditLog.findFirstOrThrow({ where: { entityId: a.id, action: 'vehicle.update' } })).before!).model).toBe('T');
  });
  it('سيارة على عقد إيجار سارٍ لا تتحول إلى مملوكة', async () => {
    const o = await ops(), a = await freshVehicle(); await contract([a.id], { startDate: '2026-01-01', endDate: '2027-12-31' });
    await no(updateVehicle(o, a.id, car({ code: a.code, ownership: 'OWNED' })), /عقد/);
  });
  it('الإيقاف يحتاج سببًا', async () => { await no(setOpStatus(await ops(), (await freshVehicle()).id, 'STOPPED', ''), /سبب/); });
  it('حالة غير معروفة مرفوضة', async () => { await no(setOpStatus(await ops(), (await freshVehicle()).id, 'SOLD', 'سبب')); });
  it('توقف ثم إصلاح ثم عودة = فترة توقف واحدة مغلقة', async () => {
    const o = await ops(), v = await freshVehicle(); await setOpStatus(o, v.id, 'STOPPED', 'فحص'); await setOpStatus(o, v.id, 'IN_REPAIR', 'ورشة'); await setOpStatus(o, v.id, 'ACTIVE', '');
    const d = await prisma.downtime.findMany({ where: { vehicleId: v.id } }); expect(d.length).toBe(1); expect(d[0].endAt).not.toBeNull();
  });
  it('إيقاف السيارة لا يغلق العهدة', async () => { const { v, custodyId } = await inCustody(); await setOpStatus(await ops(), v.id, 'STOPPED', 'فحص'); expect((await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } })).status).toBe('ACTIVE'); });
  it('أرشفة سيارة عليها عهدة مرفوضة', async () => { const { v } = await inCustody(); await no(archiveVehicle(await ops(), v.id, 'بيع'), /عهدة/); });
  it('المؤرشفة لا تُسند، وتعود بعد إلغاء الأرشفة', async () => {
    const o = await ops(), v = await freshVehicle(), d = await freshDriver(); await archiveVehicle(o, v.id, 'بيع');
    await no(assignVehicle(o, { vehicleId: v.id, driverId: d.user.id }), 'NOT_FOUND'); await archiveVehicle(o, v.id, 'رجوع'); await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id });
  });
});

describe('دورة العهدة', () => {
  const pending = async () => { const v = await freshVehicle(), d = await freshDriver(), c = await assignVehicle(await ops(), { vehicleId: v.id, driverId: d.user.id }); return { v, d, c }; };
  it('لا تُسند لمندوب معطّل', async () => { const d = await freshDriver(); await setUserActive(await owner(), d.user.id, false, 'انتهى'); await no(assignVehicle(await ops(), { vehicleId: (await freshVehicle()).id, driverId: d.user.id }), /نشط/); });
  it('لا تُسند لموظف ليس مندوبًا', async () => { const o = await ops(); await no(assignVehicle(o, { vehicleId: (await freshVehicle()).id, driverId: o.user.id }), /مندوب/); });
  it.each<[string, object]>([['بلا عداد', { fuel: 50 }], ['بلا وقود', { odometer: 1000 }], ['وقود 101٪', { odometer: 1000, fuel: 101 }], ['وقود سالب', { odometer: 1000, fuel: -1 }], ['عداد سالب', { odometer: -5, fuel: 50 }]])('استلام مرفوض: %s', async (_n, h) => { const { d, c } = await pending(); await no(confirmPickup(d.ctx, c.id, h)); });
  it('استلام بعداد أقل من آخر قراءة مرفوض ولا يفتح العهدة', async () => {
    const { v, d, c } = await pending(); await addManualReading(await ops(), v.id, 5000, 'سابقة'); await no(confirmPickup(d.ctx, c.id, { odometer: 4999, fuel: 50 }), /أقل/);
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('PENDING_PICKUP');
  });
  it('سيارة توقفت بعد التعيين لا تُستلم', async () => { const { v, d, c } = await pending(); await setOpStatus(await ops(), v.id, 'STOPPED', 'عطل'); await no(confirmPickup(d.ctx, c.id, H), /جاهزة/); });
  it('لا يؤكد الاستلام مرتين', async () => { const { d, c } = await pending(); await confirmPickup(d.ctx, c.id, H); await no(confirmPickup(d.ctx, c.id, H)); });
  it('لا طلب تسليم قبل الاستلام', async () => { const { d, c } = await pending(); await no(requestReturn(d.ctx, c.id, H)); });
  it('لا اعتماد تسليم بلا طلب', async () => { const { custodyId } = await inCustody(); await no(approveReturn(await ops(), custodyId), /طلب/); });
  it('عداد التسليم أقل من الاستلام مرفوض', async () => { const { d, custodyId } = await inCustody(); await no(requestReturn(d.ctx, custodyId, { odometer: 900, fuel: 40 }), /أقل/); });
  it('طلب التسليم لا يحرر السيارة قبل الاعتماد', async () => {
    const { v, d, custodyId } = await inCustody(); await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40 });
    await no(assignVehicle(await ops(), { vehicleId: v.id, driverId: (await freshDriver()).user.id }), 'CONFLICT');
  });
  it('بعد الاعتماد يستلمها مندوب آخر من العداد نفسه', async () => {
    const o = await ops(), { v, d, custodyId } = await inCustody(), e = await freshDriver(); await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40 }); await approveReturn(o, custodyId);
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: e.user.id }); expect((await confirmPickup(e.ctx, c.id, { odometer: 1100, fuel: 40 })).status).toBe('ACTIVE');
  });
  it('إلغاء التعيين يحتاج سببًا ويحرر السيارة والمندوب', async () => { const o = await ops(), { v, d, c } = await pending(); await no(cancelAssignment(o, c.id, ' '), /سبب/); await cancelAssignment(o, c.id, 'تغيير'); await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id }); });
  it('العهدة الفعلية لا تُلغى', async () => { const { custodyId } = await inCustody(); await no(cancelAssignment(await ops(), custodyId, 'سبب'), /تسليم/); });
  it('إذا اشترط المالك الصور فلا استلام بدونها', async () => {
    const w = await owner(), { d, c } = await pending(); await saveSetting(w, 'handover.pickup', { odometer: true, fuel: true, photos: true, notes: false });
    try { await no(confirmPickup(d.ctx, c.id, H), /صورة/); await confirmPickup(d.ctx, c.id, { ...H, photoCount: 1 }); } finally { await saveSetting(w, 'handover.pickup', { odometer: true, fuel: true, photos: false, notes: false }); }
  });
});

describe('العداد', () => {
  it.each([-1, 2_000_001, 10.5])('قراءة %s مرفوضة', async (x) => { await no(addManualReading(await ops(), (await freshVehicle()).id, x, 'اختبار')); });
  it('قفزة 5,000 كم في يوم مرفوضة، و1,000 مقبولة', async () => { const o = await ops(), { v } = await inCustody(); await no(addManualReading(o, v.id, 6000, 'قفزة'), /منطقية/); expect((await addManualReading(o, v.id, 2000, 'عادية')).value).toBe(2000); });
  it('مندوب بلا سيارة لا يحدّث عدادًا', async () => { await no(driverReading((await freshDriver()).ctx, 100), /مستلمة/); });
  it('التصحيح بلا سبب مرفوض', async () => { const o = await ops(), r = await addManualReading(o, (await freshVehicle()).id, 100, ''); await no(correctReading(o, r.id, 90, ''), /سبب/); });
  it('التصحيح يُبقي القراءة القديمة في السجل ويعتمد الجديدة', async () => {
    const o = await ops(), v = await freshVehicle(), r = await addManualReading(o, v.id, 9000, ''); await correctReading(o, r.id, 900, 'صفر زائد');
    expect((await latestReading(prisma as never, v.id))!.value).toBe(900); expect(await prisma.odometerReading.count({ where: { vehicleId: v.id } })).toBe(2);
  });
  it('لا تُصحّح القراءة نفسها مرتين', async () => { const o = await ops(), r = await addManualReading(o, (await freshVehicle()).id, 100, ''); await correctReading(o, r.id, 90, 'خطأ'); await no(correctReading(o, r.id, 80, 'خطأ'), /مصححة/); });
  it('تصحيح يتجاوز القراءة التالية مرفوض', async () => { const o = await ops(), v = await freshVehicle(), a = await addManualReading(o, v.id, 100, ''); await addManualReading(o, v.id, 200, ''); await no(correctReading(o, a.id, 250, 'خطأ'), /المجاورة/); });
  it('التصحيح يلتزم بالحد الأعلى نفسه', async () => { const o = await ops(), r = await addManualReading(o, (await freshVehicle()).id, 100, ''); await no(correctReading(o, r.id, 9_999_999, 'خطأ كتابة')); });
});
