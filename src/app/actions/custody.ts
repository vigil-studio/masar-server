'use server';
import { run, fd, type ActionState } from './_run';
import { assignVehicle, confirmPickup, requestReturn, approveReturn, rejectReturn, cancelAssignment } from '@/server/custody';
import { driverReading } from '@/server/odometer';
import { inspectFiles } from '@/server/files';
import { DomainError } from '@/lib/errors';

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
    const c = await confirmPickup(ctx, fd.id(f, 'custodyId'), { ...handover(f), photoCount: files.length }, files);
    return { message: c.pickupOnBehalf ? t('تم توثيق الاستلام بالنيابة عن المندوب.', 'Pickup documented on behalf of the driver.') : t('تم تأكيد الاستلام. العهدة فعلية الآن.', 'Pickup confirmed. Custody is now active.') };
  }, '/');
}
export async function returnRequestAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const id = fd.id(f, 'custodyId');
    await requestReturn(ctx, id, { ...handover(f), photoCount: files.length }, files);
    return { message: ctx.kind === 'DRIVER' ? t('تم إرسال طلب التسليم. تبقى العهدة مفتوحة حتى يعتمدها المسؤول.', 'Return requested. Custody stays open until approved.') : t('سُجّل التسليم بالنيابة عن المندوب. اعتمده لإغلاق العهدة.', 'Return recorded on behalf of the driver. Approve it to close the custody.') };
  }, '/');
}
export async function approveReturnAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await approveReturn(ctx, fd.id(f, 'custodyId'), fd.str(f, 'note'), fd.str(f, 'requestedAt'));
    return { message: t('تم اعتماد التسليم وإغلاق العهدة.', 'Return approved; custody closed.') };
  }, '/');
}
export async function rejectReturnAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await rejectReturn(ctx, fd.id(f, 'custodyId'), fd.str(f, 'reason'), fd.str(f, 'requestedAt'));
    return { message: t('رُفض طلب التسليم وأُلغيت قراءة عداده. العهدة فعلية والمندوب أُشعر.', 'Return request rejected and its odometer reading voided. Custody is active again and the driver was notified.') };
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
    const v = fd.int(f, 'odometer');
    // خانة فارغة ليست «صفر كيلومتر»
    if (v == null || Number.isNaN(v)) throw new DomainError('اكتب قراءة العداد بالأرقام.', 'Enter the odometer reading in digits.');
    await driverReading(ctx, v);
    return { message: t('تم تحديث العداد.', 'Odometer updated.') };
  }, '/');
}
