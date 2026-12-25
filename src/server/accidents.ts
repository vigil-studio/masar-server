import { Prisma } from '@prisma/client';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { effectivePerms } from '@/lib/perms';
import { dayEndExclusive, dayStart } from '@/lib/time';
import { notifyByPerm, notifyUsers } from './notify';
import { alreadySaved, sameFiles, withStoredFiles, type CheckedFile } from './files';
import { ISSUE_TYPES } from './issues';

/**
 * الحوادث سجل مستقل عن بلاغات الصيانة.
 * - العهدة والمندوب يُؤخذان من سجل العهد وقت الحادث، ولا يتغيران إذا انتقلت السيارة لاحقًا.
 * - تسجيل الحادث لا يغيّر حالة السيارة ولا العهدة ولا يضيف أي تكلفة.
 * - التكلفة = المصاريف المرتبطة بالحادث + مصاريف بلاغات الإصلاح المرتبطة به، وكل مصروف يُحسب مرة واحدة.
 */
export const ACCIDENT_STATUSES = ['NEW', 'REVIEW', 'FOLLOW_UP', 'CLOSED'] as const;
export type AccidentStatus = (typeof ACCIDENT_STATUSES)[number];

const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max);
const MINUTE = 60_000;

/** العهدة التي كانت السيارة عليها في لحظة معينة (من السجل فقط) */
async function custodyAt(where: { vehicleId?: number; driverId?: number; companyId: number }, at: Date) {
  return prisma.custody.findFirst({
    where: {
      vehicleId: where.vehicleId, driverId: where.driverId, vehicle: { companyId: where.companyId },
      status: { in: ['ACTIVE', 'RETURN_REQUESTED', 'CLOSED'] },
      // حقل الوقت في النموذج بالدقيقة، فنقبل نفس دقيقة الاستلام
      startAt: { not: null, lt: new Date(Math.floor(at.getTime() / MINUTE) * MINUTE + MINUTE) },
      OR: [{ endAt: null }, { endAt: { gte: at } }],
    },
    orderBy: { startAt: 'desc' },
  });
}

export type AccidentInput = { vehicleId?: number | null; occurredAt: Date | null; place: string; description: string; unusable?: boolean; externalRef?: string; externalBy?: string; clientKey?: string | null; issueId?: number | null };

function validateCore(i: Pick<AccidentInput, 'occurredAt' | 'place' | 'description'>) {
  if (!i.occurredAt || isNaN(i.occurredAt.getTime())) throw new DomainError('تاريخ الحادث ووقته مطلوبان.', 'Accident date and time are required.');
  if (i.occurredAt.getTime() > Date.now() + 5 * MINUTE) throw new DomainError('وقت الحادث في المستقبل. راجع التاريخ.', 'Accident time is in the future. Check the date.');
  if (i.occurredAt < new Date('2000-01-01')) throw new DomainError('تاريخ الحادث غير صحيح.', 'Invalid accident date.');
  const place = text(i.place, 300), description = text(i.description, 2000);
  if (place.length < 3) throw new DomainError('اكتب مكان الحادث.', 'Enter the accident place.');
  if (description.length < 5) throw new DomainError('اكتب وصفًا مختصرًا لما حدث.', 'Describe what happened.');
  return { place, description, occurredAt: i.occurredAt };
}

export async function createAccident(ctx: Ctx, i: AccidentInput, files: CheckedFile[] = []) {
  const cid = ctx.user.companyId;
  const driver = ctx.kind === 'DRIVER';
  if (driver ? !ctx.perms.has('driver.accidents') : !ctx.perms.has('accidents.manage')) throw new ForbiddenError();
  const clientKey = i.clientKey ? `${ctx.user.id}:${text(i.clientKey, 60)}` : null;
  const resent = async <T extends { id: number; number: number; place: string; description: string; unusable: boolean; occurredAt: Date }>(x: T) => {
    if (x.place === text(i.place, 300) && x.description === text(i.description, 2000) && x.unusable === !!i.unusable && Math.floor(x.occurredAt.getTime() / MINUTE) === Math.floor((i.occurredAt?.getTime() ?? 0) / MINUTE) && (await sameFiles(cid, 'accident', x.id, files))) return x;
    throw alreadySaved(x.number, 'accident');
  };
  if (clientKey) {
    const same = await prisma.accident.findUnique({ where: { companyId_clientKey: { companyId: cid, clientKey } } });
    if (same) return resent(same);
  }
  const core = validateCore(i);
  let vehicleId: number, custody: Awaited<ReturnType<typeof custodyAt>>;
  if (driver) {
    custody = await custodyAt({ driverId: ctx.user.id, companyId: cid }, core.occurredAt);
    if (!custody) throw new DomainError('لم تكن هناك سيارة في عهدتك في هذا الوقت. راجع الوقت أو تواصل مع المسؤول.', 'You had no vehicle in custody at that time. Check the time or contact your supervisor.', 'NO_CUSTODY');
    if (i.vehicleId != null && i.vehicleId !== custody.vehicleId) throw new ForbiddenError();
    vehicleId = custody.vehicleId;
  } else {
    const v = await prisma.vehicle.findFirst({ where: { id: i.vehicleId ?? -1, companyId: cid } });
    if (!v) throw new DomainError('اختر السيارة.', 'Choose the vehicle.');
    vehicleId = v.id;
    custody = await custodyAt({ vehicleId, companyId: cid }, core.occurredAt);
  }
  // بلاغ قديم من نوع «حادث» يُربط بسجل الحادث الجديد بدل تكراره
  if (i.issueId) {
    requirePerm(ctx, 'accidents.manage');
    const iss = await prisma.issue.findFirst({ where: { id: i.issueId, companyId: cid, vehicleId } });
    if (!iss) throw new DomainError('البلاغ لا يخص هذه السيارة.', 'The issue does not belong to this vehicle.');
    if (iss.accidentId) throw new DomainError('البلاغ مرتبط بحادث مسجّل.', 'This issue is already linked to an accident.');
  }
  for (let attempt = 0; ; attempt++) {
    try {
      return await withStoredFiles(ctx, 'accident', files, async (tx, attach) => {
        const last = await tx.accident.aggregate({ where: { companyId: cid }, _max: { number: true } });
        const a = await tx.accident.create({
          data: {
            companyId: cid, number: (last._max.number ?? 0) + 1, vehicleId, custodyId: custody?.id ?? null, driverId: custody?.driverId ?? null, reporterId: ctx.user.id,
            ...core, unusable: !!i.unusable, externalRef: text(i.externalRef, 80) || null, externalBy: text(i.externalBy, 80) || null, clientKey,
          },
        });
        await attach(a.id);
        if (i.issueId) {
          await tx.issue.update({ where: { id: i.issueId }, data: { accidentId: a.id } });
          await tx.accidentEvent.create({ data: { accidentId: a.id, kind: 'ISSUE', toVal: String(i.issueId), byId: ctx.user.id } });
        }
        await tx.accidentEvent.create({ data: { accidentId: a.id, kind: 'CREATED', toVal: 'NEW', note: files.length ? String(files.length) : null, byId: ctx.user.id } });
        await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'accident.create', entity: 'accident', entityId: a.id, after: { number: a.number, vehicleId, custodyId: a.custodyId, unusable: a.unusable, files: files.length } });
        const v = await tx.vehicle.findUniqueOrThrow({ where: { id: vehicleId }, select: { code: true } });
        await notifyByPerm(tx, cid, 'accidents.view', { kind: 'accident.new', title: `حادث جديد #${a.number} على السيارة ${v.code}`, body: a.unusable ? 'المُبلّغ أفاد أن السيارة لا تصلح للاستخدام' : undefined, link: `/accidents/${a.id}` }, ctx.user.id);
        return a;
      });
    } catch (e) {
      if (!(e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002')) throw e;
      if (clientKey) {
        const same = await prisma.accident.findUnique({ where: { companyId_clientKey: { companyId: cid, clientKey } } });
        if (same) return resent(same);
      }
      if (attempt >= 4) throw new DomainError('تسجيل متزامن. حاول مرة أخرى.', 'Concurrent save. Try again.', 'CONFLICT');
    }
  }
}

const detail = { vehicle: true, driver: { select: { id: true, name: true, driverCode: true } }, reporter: { select: { id: true, name: true } }, assignee: { select: { id: true, name: true } }, custody: true, issues: { include: { stage: true }, orderBy: { id: 'asc' as const } } };

/** من لا يملك الحادث يرى «غير موجود» لا «ممنوع»، فلا يُستدل على وجوده */
export async function getAccidentForCtx(ctx: Ctx, id: number) {
  const a = await prisma.accident.findFirst({ where: { id, companyId: ctx.user.companyId }, include: detail });
  if (!a) throw new NotFoundError();
  if (ctx.kind === 'DRIVER') {
    if (a.reporterId !== ctx.user.id || !ctx.perms.has('driver.accidents')) throw new NotFoundError();
  } else if (!ctx.perms.has('accidents.view') && a.assigneeId !== ctx.user.id) throw new NotFoundError();
  return a;
}
const closed = () => new DomainError('الحادث مغلق. أعد فتحه أولًا.', 'The accident is closed. Reopen it first.', 'CLOSED');
/** داخل كل معاملة تكتب على الحادث: إغلاق سبقها بلحظة يوقفها */
async function stillOpen(tx: Tx, id: number) {
  if ((await tx.accident.updateMany({ where: { id, status: { not: 'CLOSED' } }, data: { updatedAt: new Date() } })).count !== 1) throw closed();
}

export async function changeAccidentStatus(ctx: Ctx, id: number, to: string, note?: string) {
  requirePerm(ctx, 'accidents.manage');
  const a = await getAccidentForCtx(ctx, id);
  if (!ACCIDENT_STATUSES.includes(to as AccidentStatus)) throw new DomainError('اختر حالة صحيحة.', 'Choose a valid status.');
  if (to === a.status) return;
  const why = text(note, 1000);
  if (to === 'NEW') throw new DomainError('لا يعود الحادث إلى «جديد».', 'An accident cannot go back to New.');
  if (to === 'CLOSED' && why.length < 3) throw new DomainError('اكتب سبب الإغلاق.', 'Enter the closing reason.');
  if (a.status === 'CLOSED' && why.length < 3) throw new DomainError('اكتب سبب إعادة الفتح.', 'Enter the reason for reopening.');
  await prisma.$transaction(async (tx) => {
    // المصروف المباشر وفاتورة بلاغ الإصلاح وتقديره: كلها تكلفة الحادث، فلا يُغلق وأحدها معلّق. الفحص داخل المعاملة.
    if (to === 'CLOSED') {
      const exp = await tx.expense.count({ where: { companyId: ctx.user.companyId, status: { in: ['PENDING', 'RETURNED'] }, OR: [{ accidentId: id }, { issue: { accidentId: id } }] } });
      const est = await tx.repairEstimate.count({ where: { status: 'PENDING', issue: { accidentId: id } } });
      if (exp || est) throw new DomainError('يوجد مصروف أو تقدير على الحادث أو بلاغ إصلاحه بانتظار قرار المالك. أغلق الحادث بعده.', 'An expense or estimate on this accident or its repair issue awaits the owner. Close it after the decision.', 'PENDING_EXPENSE');
    }
    const r = await tx.accident.updateMany({ where: { id, status: a.status }, data: { status: to, ...(to === 'CLOSED' ? { closeReason: why, closedAt: new Date() } : { closeReason: null, closedAt: null }) } });
    if (r.count !== 1) throw new DomainError('تغيّرت حالة الحادث. حدّث الصفحة.', 'Accident status changed. Refresh.', 'CONFLICT');
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'STATUS', fromVal: a.status, toVal: to, note: why || null, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'accident.status', entity: 'accident', entityId: id, before: { status: a.status, closeReason: a.closeReason }, after: { status: to }, reason: why || null });
    const reporter = await tx.user.findUnique({ where: { id: a.reporterId }, select: { role: { select: { kind: true } } } });
    if (a.reporterId !== ctx.user.id) await notifyUsers(tx, ctx.user.companyId, [a.reporterId], { kind: 'accident.status', title: `الحادث #${a.number}: ${({ REVIEW: 'قيد المراجعة', FOLLOW_UP: 'قيد المتابعة', CLOSED: 'مغلق' } as Record<string, string>)[to]}`, link: reporter?.role.kind === 'DRIVER' ? `/driver/accidents/${id}` : `/accidents/${id}` });
  });
}

export async function assignAccident(ctx: Ctx, id: number, assigneeId: number | null) {
  requirePerm(ctx, 'accidents.manage');
  const a = await getAccidentForCtx(ctx, id);
  if (a.status === 'CLOSED') throw closed();
  if ((a.assigneeId ?? null) === assigneeId) return;
  let name: string | null = null;
  if (assigneeId) {
    const u = await prisma.user.findFirst({ where: { id: assigneeId, companyId: ctx.user.companyId, active: true }, include: { role: true } });
    if (!u || !effectivePerms(u.role.kind, u.role.permissions).has('accidents.manage')) throw new DomainError('اختر مسؤولًا مخوّلًا بمتابعة الحوادث.', 'Choose a user authorised to follow up accidents.');
    name = u.name;
  }
  await prisma.$transaction(async (tx) => {
    await stillOpen(tx, id);
    await tx.accident.update({ where: { id }, data: { assigneeId } });
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'ASSIGN', fromVal: a.assignee?.name ?? null, toVal: name, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'accident.assign', entity: 'accident', entityId: id, before: { assigneeId: a.assigneeId }, after: { assigneeId } });
    if (assigneeId && assigneeId !== ctx.user.id) await notifyUsers(tx, ctx.user.companyId, [assigneeId], { kind: 'accident.assigned', title: `أُسند إليك الحادث #${a.number}`, link: `/accidents/${id}` });
  });
}

/** تعديل البيانات. تغيير الوقت يعيد قراءة العهدة من السجل لذلك الوقت. */
export async function updateAccident(ctx: Ctx, id: number, i: { occurredAt: Date | null; place: string; description: string; externalRef?: string; externalBy?: string }) {
  requirePerm(ctx, 'accidents.manage');
  const a = await getAccidentForCtx(ctx, id);
  if (a.status === 'CLOSED') throw closed();
  const core = validateCore(i);
  const data: Prisma.AccidentUncheckedUpdateInput = { ...core, externalRef: text(i.externalRef, 80) || null, externalBy: text(i.externalBy, 80) || null };
  if (Math.floor(core.occurredAt.getTime() / MINUTE) === Math.floor(a.occurredAt.getTime() / MINUTE)) data.occurredAt = a.occurredAt;
  else {
    const c = await custodyAt({ vehicleId: a.vehicleId, companyId: ctx.user.companyId }, core.occurredAt);
    data.custodyId = c?.id ?? null; data.driverId = c?.driverId ?? null;
  }
  const keys = ['occurredAt', 'place', 'description', 'externalRef', 'externalBy', 'custodyId', 'driverId'] as const;
  const changed = keys.filter((k) => k in data && String(data[k] ?? '') !== String(a[k] ?? ''));
  if (!changed.length) return;
  await prisma.$transaction(async (tx) => {
    await stillOpen(tx, id);
    await tx.accident.update({ where: { id }, data });
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'UPDATE', note: changed.join(','), byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'accident.update', entity: 'accident', entityId: id, before: Object.fromEntries(changed.map((k) => [k, a[k]])), after: Object.fromEntries(changed.map((k) => [k, data[k]])) });
  });
}

export async function addAccidentNote(ctx: Ctx, id: number, note: string) {
  const a = await getAccidentForCtx(ctx, id);
  if (ctx.kind !== 'DRIVER') requirePerm(ctx, 'accidents.manage');
  const n = text(note, 2000);
  if (!n) throw new DomainError('اكتب الملاحظة.', 'Enter a note.');
  if (a.status === 'CLOSED') throw closed();
  await prisma.$transaction(async (tx) => {
    await stillOpen(tx, id);
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'NOTE', note: n, byId: ctx.user.id } });
  });
}

export async function addAccidentFiles(ctx: Ctx, id: number, files: CheckedFile[]) {
  const a = await getAccidentForCtx(ctx, id);
  if (ctx.kind !== 'DRIVER') requirePerm(ctx, 'accidents.manage');
  if (a.status === 'CLOSED') throw closed();
  if (!files.length) return;
  await withStoredFiles(ctx, 'accident', files, async (tx, attach) => {
    await stillOpen(tx, id);
    await attach(id);
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'FILES', toVal: String(files.length), byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'accident.files', entity: 'accident', entityId: id, after: { files: files.length } });
  });
}

/** بلاغ إصلاح مرتبط بالحادث. لا تُنسخ المرفقات ولا التكلفة: يبقى كل منهما في مكانه ويظهر الرابط. */
export async function createRepairIssue(ctx: Ctx, id: number, i: { type: string; description: string }) {
  requirePerm(ctx, 'accidents.manage', 'issues.manage');
  const a = await getAccidentForCtx(ctx, id);
  if (a.status === 'CLOSED') throw closed();
  if (!ISSUE_TYPES.includes(i.type as never)) throw new DomainError('اختر نوع الإصلاح.', 'Choose the repair type.');
  const description = text(i.description, 2000);
  if (description.length < 5) throw new DomainError('اكتب المطلوب إصلاحه.', 'Describe what needs repair.');
  const cid = ctx.user.companyId;
  return prisma.$transaction(async (tx) => {
    await stillOpen(tx, id);
    // بلاغ مغلق لا يُعاد فتحه، فلا يمنع بلاغًا جديدًا لضرر ظهر بعد إعادة فتح الحادث
    const open = await tx.issue.findFirst({ where: { accidentId: id, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
    if (open) throw new DomainError(`يوجد بلاغ إصلاح مرتبط (#${open.number}). تابعه بدل إنشاء آخر.`, `A repair issue is already linked (#${open.number}). Use it instead of creating another.`, 'ALREADY_LINKED');
    const stage = await tx.issueStage.findFirst({ where: { companyId: cid, kind: 'OPEN', archived: false }, orderBy: { order: 'asc' } });
    if (!stage) throw new DomainError('لا توجد مرحلة بداية للبلاغات في الإعدادات.', 'No opening stage configured.');
    const last = await tx.issue.aggregate({ where: { companyId: cid }, _max: { number: true } });
    const issue = await tx.issue.create({ data: { companyId: cid, number: (last._max.number ?? 1000) + 1, vehicleId: a.vehicleId, reporterId: ctx.user.id, custodyId: a.custodyId, type: i.type, description, stageId: stage.id, accidentId: id } });
    await tx.issueEvent.create({ data: { issueId: issue.id, kind: 'CREATED', toVal: stage.nameAr, note: `ناتج عن الحادث #${a.number}`, byId: ctx.user.id } });
    await tx.accidentEvent.create({ data: { accidentId: id, kind: 'ISSUE', toVal: String(issue.id), note: String(issue.number), byId: ctx.user.id } });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'accident.link_issue', entity: 'accident', entityId: id, after: { issueId: issue.id, number: issue.number } });
    await notifyByPerm(tx, cid, 'issues.manage', { kind: 'issue.new', title: `بلاغ إصلاح من الحادث #${a.number} على السيارة ${a.vehicle.code}`, link: `/issues/${issue.id}` }, ctx.user.id);
    return issue;
  });
}

/** مصاريف الحادث: المباشرة + مصاريف بلاغاته، بلا تكرار (الشرط OR على جدول واحد يعيد كل مصروف مرة) */
export async function accidentExpenses(companyId: number, accidentIds: number[]) {
  if (!accidentIds.length) return [];
  const rows = await prisma.expense.findMany({ where: { companyId, OR: [{ accidentId: { in: accidentIds } }, { issue: { accidentId: { in: accidentIds } } }] }, include: { category: true, issue: { select: { id: true, number: true, accidentId: true } } }, orderBy: { id: 'asc' } });
  return rows.map((e) => ({ ...e, forAccident: (e.accidentId ?? e.issue?.accidentId)! }));
}
export function sumExpenses(rows: { status: string; total: number }[]) {
  let approved = 0, pending = 0;
  for (const r of rows) if (r.status === 'APPROVED') approved += r.total; else if (r.status === 'PENDING' || r.status === 'RETURNED') pending += r.total;
  return { approved, pending };
}

/** سجل الحادث حسب الدور: المندوب يرى تغيّر الحالة بلا ملاحظات الإدارة، وما أضافه هو فقط. */
export async function accidentEvents(ctx: Ctx, a: { id: number }) {
  const driver = ctx.kind === 'DRIVER';
  const rows = await prisma.accidentEvent.findMany({ where: { accidentId: a.id, ...(driver ? { OR: [{ kind: { in: ['CREATED', 'STATUS'] } }, { kind: { in: ['NOTE', 'FILES'] }, byId: ctx.user.id }] } : {}) }, orderBy: [{ at: 'asc' }, { id: 'asc' }] });
  const names = driver ? null : new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(rows.map((r) => r.byId))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  return rows.map((r) => ({ kind: r.kind, from: r.fromVal, to: r.toVal, at: r.at.toISOString(), by: names?.get(r.byId) ?? null, note: driver && r.kind !== 'NOTE' ? null : r.note }));
}

export type AccidentFilter = { q?: string; vehicleId?: number; status?: string; from?: string; to?: string; assigneeId?: number };
export function accidentWhere(ctx: Ctx, f: AccidentFilter): Prisma.AccidentWhereInput {
  const w: Prisma.AccidentWhereInput = { companyId: ctx.user.companyId };
  if (ctx.kind === 'DRIVER') {
    if (!ctx.perms.has('driver.accidents')) throw new ForbiddenError();
    w.reporterId = ctx.user.id;
  } else if (!ctx.perms.has('accidents.view')) throw new ForbiddenError();
  if (f.vehicleId) w.vehicleId = f.vehicleId;
  if (f.assigneeId) w.assigneeId = f.assigneeId;
  if (f.status === 'OPEN') w.status = { not: 'CLOSED' };
  else if (f.status && ACCIDENT_STATUSES.includes(f.status as AccidentStatus)) w.status = f.status;
  if (f.from || f.to) w.occurredAt = { ...(f.from ? { gte: dayStart(f.from) } : {}), ...(f.to ? { lt: dayEndExclusive(f.to) } : {}) };
  const q = f.q?.trim().slice(0, 60);
  if (q) {
    const n = Number(q.replace(/^#/, ''));
    w.OR = [{ vehicle: { code: { contains: q } } }, { vehicle: { plate: { contains: q } } }, { place: { contains: q } }, { externalRef: { contains: q } }, { driver: { name: { contains: q } } }, ...(Number.isInteger(n) && n > 0 ? [{ number: n }] : [])];
  }
  return w;
}
export async function countAccidents(ctx: Ctx, f: AccidentFilter) {
  return prisma.accident.count({ where: accidentWhere(ctx, f) });
}
export async function listAccidents(ctx: Ctx, f: AccidentFilter, page: { skip: number; take: number }, sort: 'new' | 'old' = 'new') {
  const dir = sort === 'old' ? 'asc' as const : 'desc' as const;
  return prisma.accident.findMany({ where: accidentWhere(ctx, f), include: { vehicle: { select: { id: true, code: true, plate: true } }, driver: { select: { id: true, name: true, driverCode: true } }, assignee: { select: { id: true, name: true } }, _count: { select: { issues: true } } }, orderBy: [{ occurredAt: dir }, { id: dir }], skip: page.skip, take: page.take });
}
