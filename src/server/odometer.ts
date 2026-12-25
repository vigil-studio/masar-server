import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { getSetting } from '@/lib/settings';
import { OPEN_CUSTODY } from './vehicles';

export async function latestReading(tx: Tx, vehicleId: number) {
  return tx.odometerReading.findFirst({ where: { vehicleId, supersededById: null }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
}

type Reading = { id: number; vehicleId: number; value: number; at: Date };
/** آخر قراءة لكل سيارة، وعند تمرير monthStart أيضًا آخر قراءة قبله وأول قراءة بعده. استعلامان ثابتان مهما كان عدد السيارات. */
export async function fleetReadings(companyId: number, monthStart?: Date) {
  const cut = monthStart ?? new Date(0);
  const ids = await prisma.$queryRaw<{ id: number; last: number | null; before: number | null; first: number | null }[]>`
    SELECT v.id AS id,
      (SELECT o.id FROM "OdometerReading" o WHERE o.vehicleId = v.id AND o.supersededById IS NULL ORDER BY o.at DESC, o.id DESC LIMIT 1) AS last,
      (SELECT o.id FROM "OdometerReading" o WHERE o.vehicleId = v.id AND o.supersededById IS NULL AND o.at < ${cut} ORDER BY o.at DESC, o.id DESC LIMIT 1) AS before,
      (SELECT o.id FROM "OdometerReading" o WHERE o.vehicleId = v.id AND o.supersededById IS NULL AND o.at >= ${cut} ORDER BY o.at ASC, o.id ASC LIMIT 1) AS first
    FROM "Vehicle" v WHERE v.companyId = ${companyId}`;
  const want = [...new Set(ids.flatMap((r) => [r.last, r.before, r.first]).filter((x): x is number => x != null).map(Number))];
  const rows = new Map<number, Reading>();
  for (let i = 0; i < want.length; i += 900) for (const r of await prisma.odometerReading.findMany({ where: { id: { in: want.slice(i, i + 900) } }, select: { id: true, vehicleId: true, value: true, at: true } })) rows.set(r.id, r);
  const get = (x: number | null) => (x == null ? null : rows.get(Number(x)) ?? null);
  return new Map(ids.map((r) => [Number(r.id), { last: get(r.last), before: get(r.before), first: get(r.first) }]));
}

/** يرفض القراءات غير المنطقية: أقل من السابقة، أو زيادة أكبر من الحد اليومي */
export async function validateReading(tx: Tx, companyId: number, vehicleId: number, value: number, at: Date) {
  if (!Number.isInteger(value) || value < 0 || value > 2_000_000) throw new DomainError('قراءة العداد غير صحيحة.', 'Invalid odometer reading.');
  const last = await latestReading(tx, vehicleId);
  if (!last) return;
  if (value < last.value) throw new DomainError(`القراءة أقل من آخر قراءة (${last.value} كم). إذا كانت السابقة خاطئة اطلب تصحيحها.`, `Reading is below the last one (${last.value} km). If that one is wrong, request a correction.`);
  const maxDaily = await getSetting(companyId, 'odometer.maxDailyKm');
  const days = Math.max(1, (at.getTime() - last.at.getTime()) / 86400_000);
  if (value - last.value > maxDaily * Math.ceil(days)) throw new DomainError(`الزيادة (${value - last.value} كم) غير منطقية للمدة منذ آخر قراءة.`, `The increase (${value - last.value} km) is not plausible for the time since the last reading.`);
}

export async function recordReading(tx: Tx, ctx: Ctx, vehicleId: number, value: number, source: string, note?: string | null, at = new Date()) {
  await validateReading(tx, ctx.user.companyId, vehicleId, value, at);
  return tx.odometerReading.create({ data: { vehicleId, value, source, at, byId: ctx.user.id, note: note ?? null } });
}

/** قراءة من المسؤول المخوّل */
export async function addManualReading(ctx: Ctx, vehicleId: number, value: number, note: string) {
  requirePerm(ctx, 'odometer.manage');
  const v = await prisma.vehicle.findFirst({ where: { id: vehicleId, companyId: ctx.user.companyId } });
  if (!v) throw new NotFoundError();
  return prisma.$transaction(async (tx) => {
    const r = await recordReading(tx, ctx, vehicleId, value, 'MANUAL', note);
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'odometer.manual', entity: 'vehicle', entityId: vehicleId, after: { value } });
    return r;
  });
}

/** تحديث العداد من المندوب: لسيارته الحالية فقط */
export async function driverReading(ctx: Ctx, value: number) {
  if (!ctx.perms.has('driver.odometer')) throw new ForbiddenError();
  const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['ACTIVE', 'RETURN_REQUESTED'] } } });
  if (!c) throw new DomainError('لا توجد سيارة مستلمة حاليًا.', 'You have no vehicle in custody.');
  return prisma.$transaction((tx) => recordReading(tx, ctx, c.vehicleId, value, 'DRIVER'));
}

/** تصحيح قراءة خاطئة: تبقى القديمة في السجل وتُعلَّم أنها مستبدلة */
export async function correctReading(ctx: Ctx, readingId: number, value: number, reason: string) {
  requirePerm(ctx, 'odometer.manage');
  if (!reason?.trim() || reason.trim().length < 3) throw new DomainError('اكتب سبب التصحيح.', 'Enter the correction reason.');
  const old = await prisma.odometerReading.findFirst({ where: { id: readingId, vehicle: { companyId: ctx.user.companyId } } });
  if (!old) throw new NotFoundError();
  if (old.supersededById) throw new DomainError('هذه القراءة مصححة مسبقًا.', 'Already corrected.');
  if (!Number.isInteger(value) || value < 0 || value > 2_000_000) throw new DomainError('قراءة غير صحيحة.', 'Invalid reading.');
  return prisma.$transaction(async (tx) => {
    const prev = await tx.odometerReading.findFirst({ where: { vehicleId: old.vehicleId, supersededById: null, id: { not: old.id }, at: { lte: old.at } }, orderBy: [{ at: 'desc' }, { id: 'desc' }] });
    const next = await tx.odometerReading.findFirst({ where: { vehicleId: old.vehicleId, supersededById: null, id: { not: old.id }, at: { gt: old.at } }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
    if ((prev && value < prev.value) || (next && value > next.value)) throw new DomainError('التصحيح يتعارض مع القراءات المجاورة.', 'Correction conflicts with neighbouring readings.');
    const r = await tx.odometerReading.create({ data: { vehicleId: old.vehicleId, value, source: 'CORRECTION', at: old.at, byId: ctx.user.id, note: reason.trim() } });
    // تصحيحان في اللحظة نفسها: الثاني يُرفض بدل أن تبقى قراءتان فعّالتان لوقت واحد
    const done = await tx.odometerReading.updateMany({ where: { id: old.id, supersededById: null }, data: { supersededById: r.id } });
    if (done.count !== 1) throw new DomainError('هذه القراءة صُحّحت للتو. حدّث الصفحة.', 'This reading was just corrected. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'odometer.correct', entity: 'vehicle', entityId: old.vehicleId, before: { value: old.value }, after: { value }, reason });
    return r;
  });
}
