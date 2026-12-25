import { withStoredFiles, type CheckedFile } from './files';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { todayRiyadh } from '@/lib/time';

export const OP_STATUSES = ['ACTIVE', 'STOPPED', 'IN_REPAIR', 'OUT_OF_SERVICE'] as const;
export type OpStatus = (typeof OP_STATUSES)[number];
export const OPEN_CUSTODY = ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'];

export async function getVehicleForCtx(ctx: Ctx, id: number) {
  requirePerm(ctx, 'vehicles.view');
  const v = await prisma.vehicle.findFirst({ where: { id, companyId: ctx.user.companyId } });
  if (!v) throw new NotFoundError();
  return v;
}

export type VehicleInput = { code: string; plate: string; make: string; model: string; year: number; ownership: string; notes?: string | null };
export function validateVehicle(i: VehicleInput) {
  const code = String(i.code ?? '').trim(), plate = String(i.plate ?? '').trim().replace(/\s+/g, ' ');
  if (!/^[\w؀-ۿ-]{1,12}$/.test(code)) throw new DomainError('الرقم الداخلي مطلوب (حتى 12 حرفًا).', 'Internal number is required (up to 12 chars).');
  if (plate.length < 3 || plate.length > 20) throw new DomainError('اكتب لوحة السيارة.', 'Enter the plate.');
  const make = String(i.make ?? '').trim(), model = String(i.model ?? '').trim();
  if (!make || !model) throw new DomainError('اكتب الشركة المصنّعة والموديل.', 'Enter make and model.');
  const year = Number(i.year);
  if (!Number.isInteger(year) || year < 1990 || year > 2035) throw new DomainError('سنة الصنع غير صحيحة.', 'Invalid year.');
  if (i.ownership !== 'RENTED' && i.ownership !== 'OWNED') throw new DomainError('اختر نوع الملكية.', 'Choose ownership.');
  return { code, plate, make, model, year, ownership: i.ownership, notes: i.notes?.trim() || null };
}

export async function createVehicle(ctx: Ctx, input: VehicleInput & { opStatus?: string }, files: CheckedFile[] = []) {
  requirePerm(ctx, 'vehicles.manage');
  const d = validateVehicle(input);
  const dup = await prisma.vehicle.findFirst({ where: { companyId: ctx.user.companyId, OR: [{ code: d.code }, { plate: d.plate }] } });
  if (dup) throw new DomainError('الرقم الداخلي أو اللوحة مستخدمة لسيارة أخرى.', 'Internal number or plate already used.');
  return withStoredFiles(ctx, 'vehicle', files, async (tx, attach) => {
    const v = await tx.vehicle.create({ data: { ...d, companyId: ctx.user.companyId } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'vehicle.create', entity: 'vehicle', entityId: v.id, after: d });
    await attach(v.id);
    return v;
  });
}

export async function updateVehicle(ctx: Ctx, id: number, input: VehicleInput) {
  requirePerm(ctx, 'vehicles.manage');
  const v = await getVehicleForCtx(ctx, id);
  const d = validateVehicle(input);
  const dup = await prisma.vehicle.findFirst({ where: { companyId: ctx.user.companyId, id: { not: id }, OR: [{ code: d.code }, { plate: d.plate }] } });
  if (dup) throw new DomainError('الرقم الداخلي أو اللوحة مستخدمة لسيارة أخرى.', 'Internal number or plate already used.');
  if (d.ownership === 'OWNED' && v.ownership !== 'OWNED' && (await prisma.contractVehicle.count({ where: { vehicleId: id, contract: { archived: false, endDate: { gte: todayRiyadh() } } } }))) {
    throw new DomainError('السيارة على عقد إيجار سارٍ. أنهِ العقد أو أخرجها منه قبل تحويلها إلى مملوكة.', 'The vehicle is on a live rental contract. End it or remove the vehicle first.');
  }
  await prisma.$transaction(async (tx) => {
    await tx.vehicle.update({ where: { id }, data: d });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'vehicle.update', entity: 'vehicle', entityId: id, before: { code: v.code, plate: v.plate, make: v.make, model: v.model, year: v.year, ownership: v.ownership, notes: v.notes }, after: d });
  });
}

/** تغيير الحالة التشغيلية. لا يمس العهدة. يفتح/يغلق فترة التوقف. */
export async function setOpStatus(ctx: Ctx, id: number, to: string, reason: string, opts: { issueId?: number; at?: Date } = {}) {
  requirePerm(ctx, 'vehicles.manage');
  if (!(OP_STATUSES as readonly string[]).includes(to)) throw new DomainError('حالة غير صحيحة.', 'Invalid status.');
  const r = String(reason ?? '').trim();
  if (to !== 'ACTIVE' && r.length < 3) throw new DomainError('اكتب سبب التوقف.', 'Enter the reason.');
  await getVehicleForCtx(ctx, id);
  await prisma.$transaction((tx) => applyOpStatus(tx, ctx, id, to as OpStatus, r, opts));
}

export async function applyOpStatus(tx: Tx, ctx: Ctx, id: number, to: OpStatus, reason: string, opts: { issueId?: number; at?: Date } = {}) {
  const v = await tx.vehicle.findUniqueOrThrow({ where: { id } });
  if (v.opStatus === to) return;
  const at = opts.at ?? new Date();
  await tx.vehicle.update({ where: { id }, data: { opStatus: to } });
  await tx.vehicleStatusLog.create({ data: { vehicleId: id, from: v.opStatus, to, reason: reason || null, byId: ctx.user.id, at } });
  if (v.opStatus === 'ACTIVE' && to !== 'ACTIVE') {
    await tx.downtime.create({ data: { vehicleId: id, startAt: at, reason: reason || to, issueId: opts.issueId ?? null, startedBy: ctx.user.id } });
  } else if (to === 'ACTIVE') {
    await tx.downtime.updateMany({ where: { vehicleId: id, endAt: null }, data: { endAt: at, endedBy: ctx.user.id } });
  }
  await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'vehicle.status', entity: 'vehicle', entityId: id, before: { opStatus: v.opStatus }, after: { opStatus: to }, reason });
}

/** archive: الحالة المطلوبة كما رآها المستخدم. بدونها كان الطلب «اعكس الحالة»، فضغطة من صفحة قديمة تعيد سيارة مؤرشفة. */
export async function archiveVehicle(ctx: Ctx, id: number, reason: string, archive?: boolean) {
  requirePerm(ctx, 'vehicles.manage');
  const v = await getVehicleForCtx(ctx, id);
  if (!reason?.trim()) throw new DomainError('اكتب السبب.', 'Enter a reason.');
  const to = archive ?? !v.archived;
  await prisma.$transaction(async (tx) => {
    // داخل المعاملة: تعيين يُسجَّل في اللحظة نفسها لا يترك سيارة مؤرشفة عليها عهدة
    if (to && (await tx.custody.count({ where: { vehicleId: id, status: { in: OPEN_CUSTODY } } }))) throw new DomainError('على السيارة عهدة مفتوحة.', 'Vehicle has an open custody.');
    const r = await tx.vehicle.updateMany({ where: { id, archived: !to }, data: { archived: to } });
    if (r.count !== 1) throw new DomainError(to ? 'السيارة مؤرشفة مسبقًا. حدّث الصفحة.' : 'السيارة غير مؤرشفة. حدّث الصفحة.', to ? 'The vehicle is already archived. Refresh.' : 'The vehicle is not archived. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: to ? 'vehicle.archive' : 'vehicle.unarchive', entity: 'vehicle', entityId: id, reason });
  });
}
