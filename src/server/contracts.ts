import { withStoredFiles, type CheckedFile } from './files';
import { MAX_AMOUNT, amountTooBig } from '@/lib/money';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { isDay, daysInclusive, overlapDays, maxDay, minDay } from '@/lib/time';
import { computeVat } from '@/lib/money';
import { getSetting } from '@/lib/settings';
import { notifyByPerm } from './notify';

export const SERVICE_TYPES = ['PERIODIC_MAINTENANCE', 'BREAKDOWN_REPAIR', 'TIRES', 'INSURANCE', 'ROADSIDE', 'REPLACEMENT', 'OTHER'] as const;

export async function saveOffice(ctx: Ctx, input: { id?: number; name: string; contact?: string; phone?: string; email?: string; notes?: string }) {
  requirePerm(ctx, 'contracts.manage');
  const name = input.name?.trim();
  if (!name) throw new DomainError('اكتب اسم المكتب.', 'Enter the office name.');
  const data = { name, contact: input.contact?.trim() || null, phone: input.phone?.trim() || null, email: input.email?.trim() || null, notes: input.notes?.trim() || null };
  if (data.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(data.email)) throw new DomainError('البريد غير صحيح.', 'Invalid email.');
  return prisma.$transaction(async (tx) => {
    if (input.id) {
      const o = await tx.rentalOffice.findFirst({ where: { id: input.id, companyId: ctx.user.companyId } });
      if (!o) throw new NotFoundError();
      await tx.rentalOffice.update({ where: { id: o.id }, data });
      await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'office.update', entity: 'office', entityId: o.id, before: o, after: data });
      return o;
    }
    const o = await tx.rentalOffice.create({ data: { ...data, companyId: ctx.user.companyId } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'office.create', entity: 'office', entityId: o.id, after: data });
    return o;
  });
}

export type ContractInput = {
  id?: number; officeId: number; number: string; startDate: string; endDate: string;
  pricingBasis: string; pricingNote?: string | null; kmLimit?: number | null; kmLimitScope?: string | null; alertDays?: number | null; notes?: string | null;
  vehicles: { vehicleId: number; rentAmount: number; startOdometer?: number | null }[];
  services: { type: string; label?: string | null; terms?: string | null }[];
};

export async function saveContract(ctx: Ctx, i: ContractInput, files: CheckedFile[] = []) {
  requirePerm(ctx, 'contracts.manage');
  const cid = ctx.user.companyId;
  const number = i.number?.trim();
  if (!number) throw new DomainError('رقم العقد مطلوب.', 'Contract number is required.');
  if (!isDay(i.startDate) || !isDay(i.endDate) || i.startDate > i.endDate) throw new DomainError('تواريخ العقد غير صحيحة.', 'Invalid contract dates.');
  if (!['MONTHLY', 'DAILY', 'FIXED_PERIOD'].includes(i.pricingBasis)) throw new DomainError('اختر أساس التسعير.', 'Choose a pricing basis.');
  if (i.kmLimit != null) {
    if (!Number.isInteger(i.kmLimit) || i.kmLimit <= 0) throw new DomainError('حد الكيلومترات غير صحيح.', 'Invalid km limit.');
    if (i.kmLimitScope !== 'CONTRACT_TOTAL' && i.kmLimitScope !== 'PER_MONTH') throw new DomainError('حدّد هل حد الكيلومترات للعقد كله أو لكل شهر.', 'Specify whether the km limit is for the whole contract or per month.');
  }
  if (!i.vehicles.length) throw new DomainError('أضف سيارة واحدة على الأقل.', 'Add at least one vehicle.');
  const office = await prisma.rentalOffice.findFirst({ where: { id: i.officeId, companyId: cid } });
  if (!office) throw new DomainError('اختر مكتب التأجير.', 'Choose the rental office.');
  const ids = i.vehicles.map((v) => v.vehicleId);
  if (new Set(ids).size !== ids.length) throw new DomainError('سيارة مكررة في العقد.', 'Duplicate vehicle in contract.');
  const vs = await prisma.vehicle.findMany({ where: { id: { in: ids }, companyId: cid } });
  if (vs.length !== ids.length) throw new NotFoundError();
  if (vs.some((v) => v.ownership !== 'RENTED')) throw new DomainError('السيارة المملوكة لا تحتاج عقد إيجار.', 'Owned vehicles do not need a rental contract.');
  for (const v of i.vehicles) if (!Number.isInteger(v.rentAmount) || v.rentAmount <= 0) throw new DomainError('مبلغ الإيجار لكل سيارة مطلوب.', 'Rent amount per vehicle is required.');
  if (i.vehicles.some((v) => v.rentAmount > MAX_AMOUNT)) throw amountTooBig();
  for (const v of i.vehicles) if (v.startOdometer != null && (!Number.isInteger(v.startOdometer) || v.startOdometer < 0 || v.startOdometer > 2_000_000)) throw new DomainError('عداد البداية غير صحيح. اكتبه بالأرقام.', 'Invalid start odometer. Enter digits only.');
  if (i.alertDays != null && (!Number.isInteger(i.alertDays) || i.alertDays < 1 || i.alertDays > 180)) throw new DomainError('أيام التنبيه قبل النهاية: من 1 إلى 180.', 'Alert days before the end: 1 to 180.');
  const services = i.services.filter((s) => SERVICE_TYPES.includes(s.type as never));
  const data = {
    officeId: office.id, number, startDate: i.startDate, endDate: i.endDate, pricingBasis: i.pricingBasis,
    pricingNote: i.pricingNote?.trim() || null, kmLimit: i.kmLimit ?? null, kmLimitScope: i.kmLimit != null ? i.kmLimitScope! : null,
    alertDays: i.alertDays ?? (await getSetting(cid, 'contracts.alertDaysDefault')), notes: i.notes?.trim() || null,
  };
  return withStoredFiles(ctx, 'contract', files, async (tx, attach) => {
    let id = i.id;
    if (await tx.contract.findFirst({ where: { companyId: cid, number, id: id ? { not: id } : undefined } })) throw new DomainError('رقم العقد مستخدم.', 'Contract number already exists.');
    // لا عقدين متداخلين للسيارة نفسها (داخل المعاملة: عقدان يُحفظان معًا لا يمران كلاهما)
    await assertNoContractOverlap(tx, cid, ids, i.startDate, i.endDate, id);
    if (id) {
      const old = await tx.contract.findFirst({ where: { id, companyId: cid }, include: { vehicles: true, services: true } });
      if (!old) throw new NotFoundError();
      // إيجار مسجّل سابقًا يجب أن يبقى داخل مدة العقد وعلى سياراته
      const rent = await tx.expense.findFirst({ where: { contractId: id, source: 'CONTRACT', status: { not: 'REJECTED' }, OR: [{ vehicleId: { notIn: ids } }, { serviceStart: { lt: i.startDate } }, { serviceEnd: { gt: i.endDate } }] }, include: { vehicle: true } });
      if (rent) throw new DomainError(`يوجد إيجار مسجّل للسيارة ${rent.vehicle?.code ?? ''} يخرج عن العقد بعد هذا التعديل.`, `Recorded rent for vehicle ${rent.vehicle?.code ?? ''} would fall outside the contract after this change.`);
      await tx.contract.update({ where: { id }, data });
      await tx.contractVehicle.deleteMany({ where: { contractId: id } });
      await tx.contractService.deleteMany({ where: { contractId: id } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'contract.update', entity: 'contract', entityId: id, before: old, after: { ...data, vehicles: i.vehicles, services } });
    } else {
      const c = await tx.contract.create({ data: { ...data, companyId: cid } });
      id = c.id;
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'contract.create', entity: 'contract', entityId: id, after: { ...data, vehicles: i.vehicles, services } });
    }
    for (const v of i.vehicles) await tx.contractVehicle.create({ data: { contractId: id!, vehicleId: v.vehicleId, rentAmount: v.rentAmount, startOdometer: v.startOdometer ?? null } });
    for (const s of services) await tx.contractService.create({ data: { contractId: id!, type: s.type, label: s.label?.trim() || null, terms: s.terms?.trim() || null } });
    await attach(id!);
    return id!;
  });
}

async function assertNoContractOverlap(tx: Tx, companyId: number, vehicleIds: number[], start: string, end: string, exceptId?: number) {
  const o = await tx.contractVehicle.findFirst({ where: { vehicleId: { in: vehicleIds }, contract: { companyId, archived: false, id: exceptId ? { not: exceptId } : undefined, startDate: { lte: end }, endDate: { gte: start } } }, include: { vehicle: true, contract: true } });
  if (o) throw new DomainError(`السيارة ${o.vehicle.code} مرتبطة بعقد آخر في نفس الفترة (${o.contract.number}).`, `Vehicle ${o.vehicle.code} is on another contract in the same period (${o.contract.number}).`, 'CONFLICT');
}

/** لا سجلَي إيجار متداخلين للسيارة نفسها. المرفوض لا يُحسب. */
export async function assertNoRentOverlap(tx: Tx, companyId: number, vehicleId: number, start: string, end: string, exceptId?: number) {
  const o = await tx.expense.findFirst({ where: { companyId, source: 'CONTRACT', vehicleId, status: { not: 'REJECTED' }, id: exceptId ? { not: exceptId } : undefined, serviceStart: { lte: end }, serviceEnd: { gte: start } } });
  if (o) throw new DomainError('يوجد سجل إيجار لنفس السيارة يتداخل مع هذه الفترة.', 'A rent record already overlaps this period for this vehicle.', 'CONFLICT');
}

/**
 * يُعدّ سجل إيجار من العقد لفترة خدمة محددة، كمصروف بانتظار اعتماد المالك.
 * المبلغ يُدخله المسؤول (أو يُقترح من مبلغ العقد) — لا قاعدة تلقائية لاحتساب جزء الشهر.
 */
export async function prepareRent(ctx: Ctx, input: { contractId: number; vehicleId: number; serviceStart: string; serviceEnd: string; amount: number; docDate: string; note?: string }) {
  requirePerm(ctx, 'expenses.create');
  const cid = ctx.user.companyId;
  const c = await prisma.contract.findFirst({ where: { id: input.contractId, companyId: cid }, include: { vehicles: true } });
  if (!c) throw new NotFoundError();
  if (c.archived) throw new DomainError('العقد مؤرشف. لا يُعدّ له إيجار جديد.', 'This contract is archived. No new rent can be prepared for it.', 'ARCHIVED');
  if (!c.vehicles.some((v) => v.vehicleId === input.vehicleId)) throw new DomainError('السيارة ليست ضمن العقد.', 'Vehicle is not on this contract.');
  if (!isDay(input.serviceStart) || !isDay(input.serviceEnd) || input.serviceStart > input.serviceEnd) throw new DomainError('فترة الخدمة غير صحيحة.', 'Invalid service period.');
  if (overlapDays(input.serviceStart, input.serviceEnd, c.startDate, c.endDate) !== daysInclusive(input.serviceStart, input.serviceEnd)) throw new DomainError('فترة الخدمة خارج مدة العقد.', 'Service period is outside the contract term.');
  if (!Number.isInteger(input.amount) || input.amount <= 0) throw new DomainError('المبلغ مطلوب.', 'Amount is required.');
  if (input.amount > MAX_AMOUNT) throw amountTooBig();
  if (!isDay(input.docDate)) throw new DomainError('تاريخ المستند غير صحيح.', 'Invalid document date.');
  if ((input.note ?? '').trim().length > 200) throw new DomainError('الملاحظة طويلة جدًا (الحد 200 حرف).', 'Note is too long (max 200 characters).');
  const base = `${c.number}:${input.vehicleId}:${input.serviceStart}:${input.serviceEnd}`;
  const rent = await prisma.expenseCategory.findFirst({ where: { companyId: cid, key: 'rent' } });
  const rate = await getSetting(cid, 'vat.defaultRateBp');
  const v = computeVat(input.amount, 'INCLUSIVE', rate);
  return prisma.$transaction(async (tx) => {
    await assertNoRentOverlap(tx, cid, input.vehicleId, input.serviceStart, input.serviceEnd);
    // السجل المرفوض يبقى في التاريخ بمرجعه، والمحاولة التالية تأخذ مرجعًا برقم محاولة
    const tries = await tx.expense.count({ where: { companyId: cid, source: 'CONTRACT', OR: [{ sourceRef: base }, { sourceRef: { startsWith: `${base}#` } }] } });
    const ref = tries ? `${base}#${tries + 1}` : base;
    const e = await tx.expense.create({
      data: {
        companyId: cid, vehicleId: input.vehicleId, categoryId: rent!.id, description: `إيجار ${c.number} (من ${maxDay(input.serviceStart, c.startDate)} إلى ${minDay(input.serviceEnd, c.endDate)})${input.note ? ' — ' + input.note : ''}`,
        source: 'CONTRACT', sourceRef: ref, docDate: input.docDate, serviceStart: input.serviceStart, serviceEnd: input.serviceEnd,
        vatMode: 'INCLUSIVE', vatRateBp: rate, ...v, contractId: c.id, status: 'PENDING', createdById: ctx.user.id,
      },
    });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'expense.rent_prepare', entity: 'expense', entityId: e.id, after: { ref, amount: input.amount } });
    await notifyByPerm(tx, cid, 'OWNER', { kind: 'approval', title: 'سجل إيجار بانتظار الاعتماد', link: '/approvals' }, ctx.user.id);
    return e;
  });
}

/** archive: الحالة المطلوبة كما رآها المستخدم، لا «اعكس الحالة». الإعادة من الأرشيف تمر بفحص التداخل نفسه الذي يمر به الحفظ. */
export async function archiveContract(ctx: Ctx, id: number, reason: string, archive?: boolean) {
  requirePerm(ctx, 'contracts.manage');
  const c = await prisma.contract.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { vehicles: true } });
  if (!c) throw new NotFoundError();
  if (!reason?.trim()) throw new DomainError('اكتب السبب.', 'Enter a reason.');
  const to = archive ?? !c.archived;
  await prisma.$transaction(async (tx) => {
    if (!to) await assertNoContractOverlap(tx, ctx.user.companyId, c.vehicles.map((v) => v.vehicleId), c.startDate, c.endDate, id);
    const r = await tx.contract.updateMany({ where: { id, archived: !to }, data: { archived: to } });
    if (r.count !== 1) throw new DomainError('تغيّرت حالة العقد. حدّث الصفحة.', 'The contract state changed. Refresh.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: to ? 'contract.archive' : 'contract.unarchive', entity: 'contract', entityId: id, reason });
  });
}
