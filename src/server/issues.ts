import { MAX_AMOUNT, amountTooBig } from '@/lib/money';
import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm, requireOwner } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { isDay } from '@/lib/time';
import { effectivePerms } from '@/lib/perms';
import { notifyByPerm, notifyUsers } from './notify';
import { alreadySaved, sameFiles, withStoredFiles, type CheckedFile } from './files';

const DONE = ['CLOSED', 'CANCELLED'];
const isClosed = () => new DomainError('البلاغ مغلق.', 'Issue is closed.', 'CLOSED');
const moved = () => new DomainError('تغيّر البلاغ منذ فتحت الصفحة. حدّثها ثم أعد المحاولة.', 'The issue changed since you opened the page. Refresh and try again.', 'CONFLICT');

// ACCIDENT نوع قديم يُقرأ فقط: الحوادث لها سجلها المستقل في accidents.ts
export const ISSUE_TYPES = ['BREAKDOWN', 'PERIODIC', 'TIRES', 'DAMAGE', 'OTHER'] as const;

async function firstStage(tx: Tx, companyId: number) {
  const s = await tx.issueStage.findFirst({ where: { companyId, kind: 'OPEN', archived: false }, orderBy: { order: 'asc' } });
  if (!s) throw new DomainError('لا توجد مرحلة بداية للبلاغات في الإعدادات.', 'No opening stage configured.');
  return s;
}

export async function createIssue(ctx: Ctx, input: { vehicleId?: number; type: string; description: string; unusable?: boolean; clientKey?: string | null }, files: CheckedFile[] = []) {
  const cid = ctx.user.companyId;
  // مفتاح النموذج: إعادة الإرسال بعد انقطاع الرد ترجع البلاغ نفسه ولا تنشئ بلاغًا ثانيًا
  const clientKey = input.clientKey ? `${ctx.user.id}:${String(input.clientKey).slice(0, 60)}` : null;
  const resent = async <T extends { id: number; number: number; type: string; description: string; unusable: boolean }>(x: T) => {
    if (x.type === input.type && x.description === String(input.description ?? '').trim() && x.unusable === !!input.unusable && (await sameFiles(cid, 'issue', x.id, files))) return x;
    throw alreadySaved(x.number, 'issue');
  };
  if (clientKey) {
    const same = await prisma.issue.findUnique({ where: { companyId_clientKey: { companyId: cid, clientKey } } });
    if (same) return resent(same);
  }
  let vehicleId: number, custodyId: number | null = null;
  if (ctx.kind === 'DRIVER') {
    if (!ctx.perms.has('driver.issues')) throw new ForbiddenError();
    const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['ACTIVE', 'RETURN_REQUESTED'] } } });
    if (!c) throw new DomainError('لا توجد سيارة في عهدتك للإبلاغ عنها. تواصل مع المسؤول.', 'You have no vehicle in custody. Contact your supervisor.');
    if (input.vehicleId != null && input.vehicleId !== c.vehicleId) throw new ForbiddenError();
    vehicleId = c.vehicleId; custodyId = c.id;
  } else {
    requirePerm(ctx, 'issues.manage');
    const v = await prisma.vehicle.findFirst({ where: { id: input.vehicleId ?? -1, companyId: cid } });
    if (!v) throw new NotFoundError();
    vehicleId = v.id;
    const c = await prisma.custody.findFirst({ where: { vehicleId, status: { in: ['ACTIVE', 'RETURN_REQUESTED'] } } });
    custodyId = c?.id ?? null;
  }
  if (input.type === 'ACCIDENT') throw new DomainError('الحادث يُسجّل من قسم الحوادث.', 'Accidents are recorded in the Accidents section.', 'USE_ACCIDENTS');
  if (!ISSUE_TYPES.includes(input.type as never)) throw new DomainError('اختر نوع البلاغ.', 'Choose the issue type.');
  const description = String(input.description ?? '').trim();
  if (description.length < 5) throw new DomainError('اكتب وصفًا للمشكلة.', 'Describe the problem.');
  if (description.length > 2000) throw new DomainError('الوصف طويل جدًا.', 'Description too long.');
  return withStoredFiles(ctx, 'issue', files, async (tx, attach) => {
    const stage = await firstStage(tx, cid);
    const last = await tx.issue.aggregate({ where: { companyId: cid }, _max: { number: true } });
    const issue = await tx.issue.create({
      data: { companyId: cid, number: (last._max.number ?? 1000) + 1, vehicleId, reporterId: ctx.user.id, custodyId, type: input.type, description, unusable: !!input.unusable, stageId: stage.id, clientKey },
    });
    await attach(issue.id);
    await tx.issueEvent.create({ data: { issueId: issue.id, kind: 'CREATED', toVal: stage.nameAr, byId: ctx.user.id } });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'issue.create', entity: 'issue', entityId: issue.id, after: { type: input.type, unusable: !!input.unusable } });
    const v = await tx.vehicle.findUniqueOrThrow({ where: { id: vehicleId } });
    await notifyByPerm(tx, cid, 'issues.manage', {
      kind: input.unusable ? 'issue.unusable' : 'issue.new',
      title: input.unusable ? `تنبيه: المندوب أفاد أن السيارة ${v.code} لا تصلح للاستخدام` : `بلاغ جديد على السيارة ${v.code}`,
      body: description.slice(0, 140), link: `/issues/${issue.id}`,
    }, ctx.user.id);
    return issue;
  }).catch(async (e: unknown) => {
    // إرسالان في اللحظة نفسها: الفهرس الفريد يردّ الثاني، فنرجع البلاغ الذي حُفظ
    const same = clientKey && (e as { code?: string })?.code === 'P2002' ? await prisma.issue.findUnique({ where: { companyId_clientKey: { companyId: cid, clientKey } } }) : null;
    if (same) return resent(same);
    throw e;
  });
}

export async function getIssueForCtx(ctx: Ctx, id: number) {
  const issue = await prisma.issue.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { stage: true, vehicle: true, reporter: true, assignee: true } });
  if (!issue) throw new NotFoundError();
  if (ctx.kind === 'DRIVER') {
    if (issue.reporterId !== ctx.user.id || !ctx.perms.has('driver.issues')) throw new NotFoundError();
  } else if (!ctx.perms.has('issues.view') && issue.assigneeId !== ctx.user.id) throw new NotFoundError();
  return issue;
}

export async function changeStage(ctx: Ctx, id: number, stageId: number, note?: string) {
  requirePerm(ctx, 'issues.manage');
  const issue = await getIssueForCtx(ctx, id);
  if (['CLOSED', 'CANCELLED'].includes(issue.stage.kind)) throw new DomainError('البلاغ مغلق.', 'Issue is closed.');
  const to = await prisma.issueStage.findFirst({ where: { id: stageId, companyId: ctx.user.companyId, archived: false } });
  if (!to) throw new NotFoundError();
  if (to.id === issue.stageId) return;
  if (to.kind === 'CANCELLED' && !note?.trim()) throw new DomainError('اكتب سبب الإلغاء.', 'Enter the cancellation reason.');
  // من سجّل البلاغ قد يكون موظفًا، ورابط بوابة المندوب لا يفتح له
  const driver = (await prisma.user.findUnique({ where: { id: issue.reporterId }, select: { role: { select: { kind: true } } } }))?.role.kind === 'DRIVER';
  await prisma.$transaction(async (tx) => {
    // الفحص والكتابة معًا: تقدير يُضاف في اللحظة نفسها لا يمر، ومن فتح صفحة قديمة لا يعيد فتح بلاغ أُغلق
    if (DONE.includes(to.kind)) {
      const pendingEst = await tx.repairEstimate.count({ where: { issueId: id, status: 'PENDING' } });
      const pendingExp = await tx.expense.count({ where: { issueId: id, status: { in: ['PENDING', 'RETURNED'] } } });
      if (pendingEst || pendingExp) throw new DomainError('يوجد تقدير أو فاتورة بانتظار قرار المالك. لا يُغلق البلاغ أو يُلغى قبلها.', 'An estimate or invoice is awaiting the owner. Close or cancel after the decision.');
    }
    const r = await tx.issue.updateMany({ where: { id, stageId: issue.stageId }, data: { stageId: to.id, cancelReason: to.kind === 'CANCELLED' ? note!.trim() : undefined } });
    if (r.count !== 1) throw moved();
    await tx.issueEvent.create({ data: { issueId: id, kind: 'STAGE', fromVal: issue.stage.nameAr, toVal: to.nameAr, note: note?.trim() || null, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'issue.stage', entity: 'issue', entityId: id, before: { stage: issue.stage.nameAr }, after: { stage: to.nameAr }, reason: note || null });
    await notifyUsers(tx, ctx.user.companyId, [issue.reporterId].filter((u) => u !== ctx.user.id), { kind: 'issue.stage', title: `بلاغك #${issue.number}: ${to.nameAr}`, link: driver ? `/driver/issues/${id}` : `/issues/${id}` });
  });
}

export async function assignIssue(ctx: Ctx, id: number, assigneeId: number | null) {
  requirePerm(ctx, 'issues.manage');
  const issue = await getIssueForCtx(ctx, id);
  if (DONE.includes(issue.stage.kind)) throw isClosed();
  let name: string | null = null;
  if (assigneeId) {
    const u = await prisma.user.findFirst({ where: { id: assigneeId, companyId: ctx.user.companyId, active: true }, include: { role: true } });
    if (!u || !effectivePerms(u.role.kind, u.role.permissions).has('issues.manage')) throw new DomainError('اختر مسؤولًا مخوّلًا بمتابعة البلاغات.', 'Choose a user authorised to handle issues.');
    name = u.name;
  }
  await prisma.$transaction(async (tx) => {
    const r = await tx.issue.updateMany({ where: { id, stageId: issue.stageId }, data: { assigneeId } });
    if (r.count !== 1) throw moved();
    await tx.issueEvent.create({ data: { issueId: id, kind: 'ASSIGN', fromVal: issue.assignee?.name ?? null, toVal: name, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'issue.assign', entity: 'issue', entityId: id, before: { assignee: issue.assignee?.name ?? null }, after: { assignee: name } });
    if (assigneeId && assigneeId !== ctx.user.id) await notifyUsers(tx, ctx.user.companyId, [assigneeId], { kind: 'issue.assigned', title: `أُسند إليك البلاغ #${issue.number}`, link: `/issues/${id}` });
  });
}

export async function updateIssueDetails(ctx: Ctx, id: number, input: { coverage: string; repairParty?: string; expectedAt?: string; note?: string }) {
  requirePerm(ctx, 'issues.manage');
  const issue = await getIssueForCtx(ctx, id);
  if (DONE.includes(issue.stage.kind)) throw isClosed();
  if (!['UNDECIDED', 'COVERED', 'NOT_COVERED'].includes(input.coverage)) throw new DomainError('اختر حالة الشمول.', 'Choose coverage.');
  const expectedAt = input.expectedAt?.trim() || null;
  if (expectedAt && !isDay(expectedAt)) throw new DomainError('تاريخ غير صحيح.', 'Invalid date.');
  await prisma.$transaction(async (tx) => {
    if (input.coverage === 'COVERED' && (await tx.expense.count({ where: { issueId: id, status: { not: 'REJECTED' } } }))) {
      throw new DomainError('يوجد مصروف إصلاح مسجّل على البلاغ. يجب رفضه قبل اعتبار الإصلاح مشمولًا.', 'A repair expense exists on this issue. Reject it before marking as covered.');
    }
    const r = await tx.issue.updateMany({ where: { id, stageId: issue.stageId }, data: { coverage: input.coverage, repairParty: input.repairParty?.trim() || null, expectedAt } });
    if (r.count !== 1) throw moved();
    if (issue.coverage !== input.coverage) await tx.issueEvent.create({ data: { issueId: id, kind: 'COVERAGE', fromVal: issue.coverage, toVal: input.coverage, byId: ctx.user.id } });
    if (input.note?.trim()) await tx.issueEvent.create({ data: { issueId: id, kind: 'NOTE', note: input.note.trim(), byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'issue.update', entity: 'issue', entityId: id, before: { coverage: issue.coverage, repairParty: issue.repairParty, expectedAt: issue.expectedAt }, after: { coverage: input.coverage, repairParty: input.repairParty, expectedAt } });
  });
}

export async function addIssueNote(ctx: Ctx, id: number, note: string, files: CheckedFile[] = []) {
  const issue = await getIssueForCtx(ctx, id);
  if (ctx.kind !== 'DRIVER') requirePerm(ctx, 'issues.manage');
  // البلاغ المغلق لا يستقبل صورًا ولا ملاحظات من المندوب؛ الواجهة تخفي النموذج والخادم يرفض
  else if (DONE.includes(issue.stage.kind)) throw isClosed();
  if (!note?.trim()) throw new DomainError('اكتب الملاحظة.', 'Enter a note.');
  await withStoredFiles(ctx, 'issue', files, async (tx, attach) => {
    await tx.issueEvent.create({ data: { issueId: issue.id, kind: 'NOTE', note: note.trim().slice(0, 2000), byId: ctx.user.id } });
    await tx.issue.update({ where: { id }, data: { updatedAt: new Date() } });
    await attach(issue.id);
  });
}

/** تقدير تكلفة إصلاح غير مشمول */
export async function addEstimate(ctx: Ctx, issueId: number, amount: number, note?: string) {
  requirePerm(ctx, 'expenses.create', 'issues.manage');
  const issue = await getIssueForCtx(ctx, issueId);
  if (['CLOSED', 'CANCELLED'].includes(issue.stage.kind)) throw new DomainError('البلاغ مغلق.', 'Issue is closed.');
  if (issue.coverage === 'COVERED') throw new DomainError('الإصلاح مشمول بالعقد: يُتابع كخدمة مستحقة من مكتب التأجير بلا تكلفة إضافية.', 'Covered by the contract: no extra cost.');
  if (!Number.isInteger(amount) || amount <= 0) throw new DomainError('المبلغ مطلوب.', 'Amount is required.');
  if (amount > MAX_AMOUNT) throw amountTooBig();
  return prisma.$transaction(async (tx) => {
    // داخل المعاملة: طلبان في اللحظة نفسها لا ينشئان تقديرين معلّقين، ولا تقدير على بلاغ أُغلق للتو
    const now = await tx.issue.findUniqueOrThrow({ where: { id: issueId }, include: { stage: true } });
    if (DONE.includes(now.stage.kind)) throw isClosed();
    if (await tx.repairEstimate.count({ where: { issueId, status: 'PENDING' } })) throw new DomainError('يوجد تقدير بانتظار القرار.', 'An estimate is already pending.', 'CONFLICT');
    if (now.coverage === 'UNDECIDED') await tx.issue.update({ where: { id: issueId }, data: { coverage: 'NOT_COVERED' } });
    const e = await tx.repairEstimate.create({ data: { issueId, amount, note: note?.trim() || null, createdById: ctx.user.id } });
    await tx.issueEvent.create({ data: { issueId, kind: 'ESTIMATE', toVal: String(amount), note: note?.trim() || null, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'estimate.create', entity: 'issue', entityId: issueId, after: { amount } });
    await notifyByPerm(tx, ctx.user.companyId, 'OWNER', { kind: 'approval', title: `تقدير إصلاح للبلاغ #${issue.number} بانتظار موافقتك`, link: '/approvals' }, ctx.user.id);
    return e;
  });
}

export async function decideEstimate(ctx: Ctx, estimateId: number, approve: boolean, reason?: string) {
  requireOwner(ctx);
  const est = await prisma.repairEstimate.findFirst({ where: { id: estimateId, issue: { companyId: ctx.user.companyId } }, include: { issue: true } });
  if (!est) throw new NotFoundError();
  if (est.status !== 'PENDING') throw new DomainError('تم البت في هذا التقدير.', 'Already decided.');
  if (!approve && !reason?.trim()) throw new DomainError('اكتب سبب الرفض.', 'Enter the rejection reason.');
  await prisma.$transaction(async (tx) => {
    const r = await tx.repairEstimate.updateMany({ where: { id: est.id, status: 'PENDING' }, data: { status: approve ? 'APPROVED' : 'REJECTED', decisionReason: reason?.trim() || null, decidedById: ctx.user.id, decidedAt: new Date() } });
    if (r.count !== 1) throw new DomainError('تم البت فيه بالفعل.', 'Already decided.', 'CONFLICT');
    await tx.issueEvent.create({ data: { issueId: est.issueId, kind: 'ESTIMATE', fromVal: 'PENDING', toVal: approve ? 'APPROVED' : 'REJECTED', note: reason?.trim() || null, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: approve ? 'estimate.approve' : 'estimate.reject', entity: 'issue', entityId: est.issueId, after: { amount: est.amount }, reason: reason || null });
  });
}
