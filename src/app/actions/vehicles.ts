'use server';
import { addAccidentFiles } from '@/server/accidents';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { createVehicle, updateVehicle, setOpStatus, archiveVehicle } from '@/server/vehicles';
import { addManualReading, correctReading } from '@/server/odometer';
import { inspectFiles, storeFiles, type Entity } from '@/server/files';
import { canAccessEntity } from '@/server/files';
import { ForbiddenError } from '@/lib/errors';
import { requirePerm } from '@/lib/auth';

const vin = (f: FormData) => ({ code: fd.str(f, 'code'), plate: fd.str(f, 'plate'), make: fd.str(f, 'make'), model: fd.str(f, 'model'), year: Number(fd.str(f, 'year')), ownership: fd.str(f, 'ownership'), notes: fd.str(f, 'notes') });

export async function createVehicleAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx) => {
    const files = await inspectFiles(fd.files(f, 'files'));
    const v = await createVehicle(ctx, vin(f));
    await storeFiles(ctx, 'vehicle', v.id, files);
    id = v.id;
  }, '/vehicles');
  if (r?.ok) redirect(`/vehicles/${id}`);
  return r;
}
export async function updateVehicleAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await updateVehicle(ctx, fd.id(f, 'id'), vin(f));
    return { message: t('تم حفظ بيانات السيارة.', 'Vehicle saved.') };
  }, '/vehicles');
}
export async function setStatusAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await setOpStatus(ctx, fd.id(f, 'id'), fd.str(f, 'status'), fd.str(f, 'reason'));
    return { message: t('تم تحديث الحالة التشغيلية.', 'Operational status updated.') };
  }, '/');
}
export async function archiveVehicleAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await archiveVehicle(ctx, fd.id(f, 'id'), fd.str(f, 'reason'));
    return { message: t('تم.', 'Done.') };
  }, '/');
}
export async function manualReadingAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const v = fd.int(f, 'value');
    await addManualReading(ctx, fd.id(f, 'id'), Number(v), fd.str(f, 'note'));
    return { message: t('تم تسجيل القراءة.', 'Reading recorded.') };
  }, '/');
}
export async function correctReadingAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await correctReading(ctx, fd.id(f, 'readingId'), Number(fd.int(f, 'value')), fd.str(f, 'reason'));
    return { message: t('تم تصحيح القراءة مع حفظ السابقة في السجل.', 'Reading corrected; the previous one stays in the log.') };
  }, '/');
}
export async function uploadAttachmentAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const entity = fd.str(f, 'entity') as Entity;
    const id = fd.id(f, 'entityId');
    if (!['vehicle', 'contract', 'issue', 'expense', 'settlement', 'custody', 'accident'].includes(entity)) throw new ForbiddenError();
    if (!(await canAccessEntity(ctx, entity, id))) throw new ForbiddenError();
    if (ctx.kind !== 'DRIVER') {
      const need = { vehicle: 'vehicles.manage', contract: 'contracts.manage', issue: 'issues.manage', expense: 'expenses.create', settlement: 'expenses.create', custody: 'custody.manage', accident: 'accidents.manage' } as const;
      requirePerm(ctx, need[entity as keyof typeof need]);
    }
    const files = await inspectFiles(fd.files(f, 'files'));
    if (!files.length) return { message: t('لم يُختر ملف.', 'No file selected.') };
    if (entity === 'accident') await addAccidentFiles(ctx, id, files);
    else await storeFiles(ctx, entity, id, files);
    return { message: t('تم رفع المرفقات.', 'Attachments uploaded.') };
  }, '/');
}
