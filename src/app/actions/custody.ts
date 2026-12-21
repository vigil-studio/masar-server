'use server';
import { run, fd, type ActionState } from './_run';
import { assignVehicle, confirmPickup, requestReturn, approveReturn, cancelAssignment } from '@/server/custody';
import { driverReading } from '@/server/odometer';
import { inspectFiles, storeFiles } from '@/server/files';

const handover = (f: FormData) => ({ odometer: fd.int(f, 'odometer'), fuel: fd.int(f, 'fuel'), notes: fd.str(f, 'notes') });

export async function assignAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await assignVehicle(ctx, { vehicleId: fd.id(f, 'vehicleId'), driverId: fd.id(f, 'driverId'), shiftLabel: fd.str(f, 'shift') });
    return { message: t('تم التعيين. السيارة محجوزة حتى توثيق الاستلام.', 'Assigned. The vehicle is reserved until pickup is documented.') };
  }, '/');
}
export async function pickupAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const c = await confirmPickup(ctx, fd.id(f, 'custodyId'), { ...handover(f), photoCount: files.length });
    await storeFiles(ctx, 'custody', c.id, files);
    return { message: c.pickupOnBehalf ? t('تم توثيق الاستلام بالنيابة عن المندوب.', 'Pickup documented on behalf of the driver.') : t('تم تأكيد الاستلام. العهدة فعلية الآن.', 'Pickup confirmed. Custody is now active.') };
  }, '/');
}
export async function returnRequestAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const id = fd.id(f, 'custodyId');
    await requestReturn(ctx, id, { ...handover(f), photoCount: files.length });
    await storeFiles(ctx, 'custody', id, files);
    return { message: t('تم إرسال طلب التسليم. تبقى العهدة مفتوحة حتى يعتمدها المسؤول.', 'Return requested. Custody stays open until approved.') };
  }, '/');
}
export async function approveReturnAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await approveReturn(ctx, fd.id(f, 'custodyId'), fd.str(f, 'note'));
    return { message: t('تم اعتماد التسليم وإغلاق العهدة.', 'Return approved; custody closed.') };
  }, '/');
}
export async function cancelAssignAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await cancelAssignment(ctx, fd.id(f, 'custodyId'), fd.str(f, 'reason'));
    return { message: t('تم إلغاء التعيين.', 'Assignment cancelled.') };
  }, '/');
}
export async function driverOdometerAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await driverReading(ctx, Number(fd.int(f, 'odometer')));
    return { message: t('تم تحديث العداد.', 'Odometer updated.') };
  }, '/');
}
