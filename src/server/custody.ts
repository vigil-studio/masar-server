import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { getSetting } from '@/lib/settings';
import { notifyByPerm, notifyUsers } from './notify';
import { recordReading } from './odometer';

const CONFLICT = new DomainError('يوجد تعارض: السيارة أو المندوب لديه عهدة مفتوحة.', 'Conflict: the vehicle or driver already has an open custody.', 'CONFLICT');

function isUniqueViolation(e: unknown) {
  return e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002';
}

/** تعيين سيارة لمندوب. يحجز السيارة كتعيين معلّق حتى توثيق الاستلام. */
export async function assignVehicle(ctx: Ctx, input: { vehicleId: number; driverId: number; shiftLabel?: string | null }) {
  requirePerm(ctx, 'custody.manage');
  const companyId = ctx.user.companyId;
  try {
    return await prisma.$transaction(async (tx) => {
      const v = await tx.vehicle.findFirst({ where: { id: input.vehicleId, companyId, archived: false } });
      if (!v) throw new NotFoundError();
      if (v.opStatus !== 'ACTIVE') throw new DomainError('السيارة متوقفة أو غير جاهزة، ولا يمكن إسنادها.', 'Vehicle is stopped or not ready and cannot be assigned.');
      const d = await tx.user.findFirst({ where: { id: input.driverId, companyId, active: true }, include: { role: true } });
      if (!d || d.role.kind !== 'DRIVER') throw new DomainError('اختر مندوبًا نشطًا.', 'Choose an active driver.');
      // فحص مبكر لرسالة أوضح؛ الضمان الفعلي هو الفهرس الفريد الجزئي في قاعدة البيانات
      const vOpen = await tx.custody.findFirst({ where: { vehicleId: v.id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } } });
      if (vOpen) throw new DomainError('السيارة عليها عهدة أو تعيين مفتوح. أغلقه أولًا.', 'Vehicle already has an open custody or assignment. Close it first.', 'CONFLICT');
      const dOpen = await tx.custody.findFirst({ where: { driverId: d.id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } } });
      if (dOpen) throw new DomainError('المندوب لديه عهدة أو تعيين مفتوح.', 'Driver already has an open custody or assignment.', 'CONFLICT');
      const c = await tx.custody.create({ data: { vehicleId: v.id, driverId: d.id, status: 'PENDING_PICKUP', shiftLabel: input.shiftLabel?.trim() || null, assignedById: ctx.user.id } });
      await audit(tx, { companyId, actorId: ctx.user.id, action: 'custody.assign', entity: 'custody', entityId: c.id, after: { vehicle: v.code, driver: d.name, shift: c.shiftLabel } });
      await notifyUsers(tx, companyId, [d.id], { kind: 'custody.assigned', title: `تم تعيين السيارة ${v.code} لك. أكّد الاستلام.`, link: '/driver' });
      return c;
    });
  } catch (e) {
    if (isUniqueViolation(e)) throw CONFLICT;
    throw e;
  }
}

type HandoverInput = { odometer?: number | null; fuel?: number | null; notes?: string | null; photoCount?: number };

async function validateHandover(companyId: number, which: 'handover.pickup' | 'handover.return', i: HandoverInput) {
  const req = await getSetting(companyId, which);
  if (req.odometer && (i.odometer == null || !Number.isInteger(i.odometer))) throw new DomainError('قراءة العداد مطلوبة.', 'Odometer reading is required.');
  if (req.fuel && (i.fuel == null || !Number.isInteger(i.fuel) || i.fuel < 0 || i.fuel > 100)) throw new DomainError('مستوى الوقود مطلوب (0–100٪).', 'Fuel level is required (0–100%).');
  if (req.notes && !i.notes?.trim()) throw new DomainError('الملاحظات مطلوبة.', 'Notes are required.');
  if (req.photos && !(i.photoCount && i.photoCount > 0)) throw new DomainError('صورة واحدة على الأقل مطلوبة.', 'At least one photo is required.');
}

/** توثيق الاستلام: من المندوب نفسه، أو من مسؤول بالنيابة عنه */
export async function confirmPickup(ctx: Ctx, custodyId: number, i: HandoverInput) {
  const c = await prisma.custody.findFirst({ where: { id: custodyId, vehicle: { companyId: ctx.user.companyId } }, include: { vehicle: true, driver: true } });
  if (!c) throw new NotFoundError();
  const self = c.driverId === ctx.user.id;
  if (self) {
    if (!ctx.perms.has('driver.handover')) throw new ForbiddenError();
  } else {
    requirePerm(ctx, 'custody.manage');
  }
  if (c.status !== 'PENDING_PICKUP') throw new DomainError('هذا التعيين ليس بانتظار الاستلام.', 'This assignment is not awaiting pickup.');
  await validateHandover(ctx.user.companyId, 'handover.pickup', i);
  const now = new Date();
  return prisma.$transaction(async (tx) => {
    const fresh = await tx.vehicle.findUniqueOrThrow({ where: { id: c.vehicleId } });
    if (fresh.opStatus !== 'ACTIVE') throw new DomainError('السيارة لم تعد جاهزة. راجع المسؤول.', 'The vehicle is no longer ready.');
    if (i.odometer != null) await recordReading(tx, ctx, c.vehicleId, i.odometer, 'PICKUP', self ? null : 'بالنيابة عن المندوب', now);
    const updated = await tx.custody.updateMany({
      where: { id: c.id, status: 'PENDING_PICKUP' },
      data: { status: 'ACTIVE', startAt: now, pickupById: ctx.user.id, pickupOnBehalf: !self, pickupOdometer: i.odometer ?? null, pickupFuel: i.fuel ?? null, pickupNotes: i.notes?.trim() || null },
    });
    if (updated.count !== 1) throw new DomainError('تغيّرت حالة التعيين. حدّث الصفحة.', 'Assignment changed. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: self ? 'custody.pickup' : 'custody.pickup_on_behalf', entity: 'custody', entityId: c.id, after: { odometer: i.odometer, fuel: i.fuel, onBehalfOf: self ? null : c.driver.name } });
    return tx.custody.findUniqueOrThrow({ where: { id: c.id } });
  });
}

/** المندوب يطلب التسليم. تبقى العهدة مفتوحة حتى يعتمدها المسؤول. */
export async function requestReturn(ctx: Ctx, custodyId: number, i: HandoverInput) {
  const c = await prisma.custody.findFirst({ where: { id: custodyId, vehicle: { companyId: ctx.user.companyId } }, include: { vehicle: true } });
  if (!c) throw new NotFoundError();
  const self = c.driverId === ctx.user.id;
  if (self ? !ctx.perms.has('driver.handover') : !ctx.perms.has('custody.manage')) throw new ForbiddenError();
  if (c.status !== 'ACTIVE') throw new DomainError('العهدة ليست فعلية.', 'Custody is not active.');
  await validateHandover(ctx.user.companyId, 'handover.return', i);
  return prisma.$transaction(async (tx) => {
    if (i.odometer != null) await recordReading(tx, ctx, c.vehicleId, i.odometer, 'RETURN');
    const r = await tx.custody.updateMany({ where: { id: c.id, status: 'ACTIVE' }, data: { status: 'RETURN_REQUESTED', returnRequestedAt: new Date(), returnOdometer: i.odometer ?? null, returnFuel: i.fuel ?? null, returnNotes: i.notes?.trim() || null } });
    if (r.count !== 1) throw new DomainError('تغيّرت حالة العهدة. حدّث الصفحة.', 'Custody state changed. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'custody.return_request', entity: 'custody', entityId: c.id, after: { odometer: i.odometer, fuel: i.fuel } });
    await notifyByPerm(tx, ctx.user.companyId, 'custody.manage', { kind: 'custody.return', title: `طلب تسليم السيارة ${c.vehicle.code}`, link: '/custody' }, ctx.user.id);
  });
}

/** اعتماد التسليم يغلق العهدة */
export async function approveReturn(ctx: Ctx, custodyId: number, note?: string) {
  requirePerm(ctx, 'custody.manage');
  const c = await prisma.custody.findFirst({ where: { id: custodyId, vehicle: { companyId: ctx.user.companyId } } });
  if (!c) throw new NotFoundError();
  if (c.status !== 'RETURN_REQUESTED') throw new DomainError('لا يوجد طلب تسليم لاعتماده.', 'No return request to approve.');
  await prisma.$transaction(async (tx) => {
    const r = await tx.custody.updateMany({ where: { id: c.id, status: 'RETURN_REQUESTED' }, data: { status: 'CLOSED', endAt: new Date(), endApprovedById: ctx.user.id } });
    if (r.count !== 1) throw new DomainError('تغيّرت الحالة. حدّث الصفحة.', 'State changed. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'custody.close', entity: 'custody', entityId: c.id, reason: note || null });
    await notifyUsers(tx, ctx.user.companyId, [c.driverId], { kind: 'custody.closed', title: 'تم اعتماد تسليم السيارة.', link: '/driver' });
  });
}

/** إلغاء تعيين معلّق قبل الاستلام */
export async function cancelAssignment(ctx: Ctx, custodyId: number, reason: string) {
  requirePerm(ctx, 'custody.manage');
  if (!reason?.trim()) throw new DomainError('اكتب سبب الإلغاء.', 'Enter a reason.');
  const c = await prisma.custody.findFirst({ where: { id: custodyId, vehicle: { companyId: ctx.user.companyId } } });
  if (!c) throw new NotFoundError();
  if (c.status !== 'PENDING_PICKUP') throw new DomainError('يمكن إلغاء التعيين المعلّق فقط. العهدة الفعلية تُغلق بالتسليم.', 'Only pending assignments can be cancelled.');
  await prisma.$transaction(async (tx) => {
    const r = await tx.custody.updateMany({ where: { id: c.id, status: 'PENDING_PICKUP' }, data: { status: 'CANCELLED', cancelReason: reason.trim() } });
    if (r.count !== 1) throw new DomainError('تغيّرت حالة التعيين. حدّث الصفحة.', 'Assignment changed. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'custody.cancel', entity: 'custody', entityId: c.id, reason });
  });
}
