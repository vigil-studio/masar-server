import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm, requireOwner } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { MAX_AMOUNT, amountTooBig, computeVat, splitByWeights, type VatMode } from '@/lib/money';
import { dayOf, daysInclusive, isDay, isServicePeriod, overlapDays } from '@/lib/time';
import { notifyByPerm } from './notify';
import { assertNoRentOverlap } from './contracts';
import { withStoredFiles, type CheckedFile } from './files';

export type ExpenseInput = {
  vehicleId?: number | null;
  allocations?: { vehicleId: number; total: number }[]; // للمصروف المشترك: الإجمالي لكل سيارة
  categoryId: number;
  description: string;
  docDate: string;
  serviceStart: string;
  serviceEnd: string;
  vatMode: VatMode;
  vatRateBp: number;
  amount: number; // شامل: الإجمالي. غير شامل: الصافي. غير خاضع: الإجمالي.
  issueId?: number | null;
  accidentId?: number | null; // مصروف على الحادث مباشرة، مثل السحب
  docException?: string | null;
  hasDocument: boolean;
};

/** حدود النصوص في الخادم، لا في خانة النموذج فقط */
const text = (v: unknown, max: number, ar: string, en: string) => {
  const s = String(v ?? '').trim();
  if (s.length > max) throw new DomainError(`${ar}: الحد ${max} حرف.`, `${en}: max ${max} characters.`, 'TOO_LONG');
  return s;
};
const badPeriod = () => new DomainError('فترة الخدمة غير صحيحة. تأكد من السنة، وأن الفترة لا تتجاوز ثلاث سنوات.', 'Invalid service period. Check the year, and keep it within three years.');

/** تحقق مشترك من التواريخ والمبلغ والضريبة لكل إدخال أو تصحيح */
function checkAmounts(i: { docDate: string; serviceStart: string; serviceEnd: string; vatMode: VatMode; vatRateBp: number; amount: number }, boundedByContract = false) {
  if (!isDay(i.docDate) || i.docDate < '2000-01-01' || i.docDate > '2100-12-31') throw new DomainError('تاريخ المستند غير صحيح.', 'Invalid document date.');
  // فترة الإيجار حدّها مدة العقد، وقد تزيد على ثلاث سنوات
  if (boundedByContract ? !(isDay(i.serviceStart) && isDay(i.serviceEnd) && i.serviceStart <= i.serviceEnd) : !isServicePeriod(i.serviceStart, i.serviceEnd)) throw badPeriod();
  if (!['INCLUSIVE', 'EXCLUSIVE', 'EXEMPT'].includes(i.vatMode)) throw new DomainError('اختر أساس الضريبة.', 'Choose the VAT basis.');
  if (!Number.isInteger(i.vatRateBp) || i.vatRateBp < 0 || i.vatRateBp > 5000) throw new DomainError('نسبة الضريبة غير صحيحة.', 'Invalid VAT rate.');
  if (!Number.isInteger(i.amount) || i.amount <= 0) throw new DomainError('المبلغ مطلوب.', 'Amount is required.');
  const v = computeVat(i.amount, i.vatMode, i.vatMode === 'EXEMPT' ? 0 : i.vatRateBp);
  if (v.total > MAX_AMOUNT) throw amountTooBig(); // بعد إضافة الضريبة
  return v;
}

/** فاتورة إصلاح واحدة للبلاغ. مصروف آخر على البلاغ (سحب، قطع) لا يمنع الفاتورة. */
async function assertOneInvoice(db: Tx, issueId: number, exceptId?: number) {
  const dup = await db.expense.findFirst({ where: { issueId, status: { not: 'REJECTED' }, category: { key: 'repair' }, id: exceptId ? { not: exceptId } : undefined } });
  if (dup) throw new DomainError('يوجد فاتورة مسجلة لهذا البلاغ. صحّحها بدل إضافة أخرى.', 'An invoice already exists for this issue. Correct it instead.');
}

/**
 * ربط المصروف ببلاغه أو حادثه: المرحلة والشمول والتقدير المعتمد وفاتورة واحدة للبلاغ.
 * تُستدعى قبل المعاملة لرسالة مبكرة، وتُعاد داخلها: بلاغ أُلغي أو صار مشمولًا في اللحظة نفسها لا تُسجّل عليه فاتورة.
 */
async function linkTo(db: Tx, cid: number, i: { catKey: string | null; vehicleId: number | null; total: number; issueId?: number | null; accidentId?: number | null }, existingId?: number) {
  let issueId: number | null = null, estimateId: number | null = null, overrun = false;
  if (i.catKey === 'repair') {
    if (!i.issueId) throw new DomainError('فاتورة الإصلاح ترتبط ببلاغ.', 'A repair invoice must be linked to an issue.');
    const issue = await db.issue.findFirst({ where: { id: i.issueId, companyId: cid }, include: { stage: true } });
    if (!issue) throw new NotFoundError();
    if (issue.stage.kind === 'CANCELLED' && !existingId) throw new DomainError('البلاغ ملغى، فلا تُسجّل عليه فاتورة.', 'The issue is cancelled: no invoice can be recorded on it.');
    if (issue.coverage === 'COVERED') throw new DomainError('الإصلاح مشمول بالعقد، فلا يُسجّل تكلفة إضافية على الشركة.', 'Covered by the contract: not recorded as extra cost.');
    if (i.vehicleId !== issue.vehicleId) throw new DomainError('السيارة لا تطابق البلاغ.', 'Vehicle does not match the issue.');
    const est = await db.repairEstimate.findFirst({ where: { issueId: issue.id, status: 'APPROVED' }, orderBy: { id: 'desc' } });
    if (!est) throw new DomainError('لا يوجد تقدير معتمد من المالك لهذا الإصلاح.', 'There is no owner-approved estimate for this repair.');
    await assertOneInvoice(db, issue.id, existingId);
    issueId = issue.id; estimateId = est.id; overrun = i.total > est.amount;
  } else if (i.issueId) {
    const issue = await db.issue.findFirst({ where: { id: i.issueId, companyId: cid } });
    if (!issue) throw new NotFoundError();
    if (i.vehicleId !== issue.vehicleId) throw new DomainError('السيارة لا تطابق البلاغ.', 'Vehicle does not match the issue.');
    issueId = issue.id;
  }
  // إذا كان البلاغ مرتبطًا بحادث فالمصروف يظهر في الحادث عبر بلاغه، فلا نربطه مرة ثانية
  let accidentId: number | null = null;
  if (i.accidentId && !issueId) {
    const acc = await db.accident.findFirst({ where: { id: i.accidentId, companyId: cid } });
    if (!acc) throw new NotFoundError();
    if (i.vehicleId !== acc.vehicleId) throw new DomainError('السيارة لا تطابق الحادث.', 'Vehicle does not match the accident.');
    if (acc.status === 'CLOSED' && !existingId) throw new DomainError('الحادث مغلق. أعد فتحه لإضافة مصروف.', 'The accident is closed. Reopen it to add an expense.', 'CLOSED');
    accidentId = acc.id;
  }
  return { issueId, estimateId, overrun, accidentId };
}

async function validateInput(ctx: Ctx, i: ExpenseInput, existingId?: number) {
  const cid = ctx.user.companyId;
  // عند التصحيح: نوع أُرشف أو بلاغ أُلغي بعد تسجيل المصروف لا يحبسه في حالة لا تُصحّح ولا تُرفض
  const cat = await prisma.expenseCategory.findFirst({ where: { id: i.categoryId, companyId: cid, archived: existingId ? undefined : false } });
  if (!cat) throw new DomainError('اختر نوع المصروف.', 'Choose the expense type.');
  if (cat.key === 'rent') throw new DomainError('الإيجار يُعدّ من صفحة العقد ليرتبط بمستنده.', 'Rent is prepared from the contract page.');
  if (cat.key === 'fuel') throw new DomainError('الوقود يأتي من مزوّد الوقود فقط في هذه النسخة.', 'Fuel comes from the fuel provider only in this version.');
  const description = text(i.description, 200, 'الوصف', 'Description');
  text(i.docException, 200, 'سبب عدم وجود المستند', 'Missing document reason');
  if (description.length < 3) throw new DomainError('اكتب وصف المصروف.', 'Enter a description.');
  const v = checkAmounts(i);
  if (!i.hasDocument && !(i.docException ?? '').trim()) throw new DomainError('أرفق المستند أو اكتب سبب عدم توفره.', 'Attach the document or explain why it is missing.');

  let vehicleId: number | null = null;
  let allocations: { vehicleId: number; net: number; vat: number; total: number }[] = [];
  if (i.allocations && i.allocations.length) {
    if (i.allocations.length < 2) throw new DomainError('المصروف المشترك يوزّع على سيارتين أو أكثر.', 'A shared expense needs two or more vehicles.');
    const ids = i.allocations.map((a) => a.vehicleId);
    if (new Set(ids).size !== ids.length) throw new DomainError('سيارة مكررة في التوزيع.', 'Duplicate vehicle in allocation.');
    if (i.allocations.some((a) => !Number.isInteger(a.total) || a.total <= 0)) throw new DomainError('كل سيارة تحتاج مبلغًا موجبًا.', 'Each vehicle needs a positive amount.');
    const sum = i.allocations.reduce((s, a) => s + a.total, 0);
    if (sum !== v.total) throw new DomainError(`مجموع التوزيع (${(sum / 100).toFixed(2)}) لا يساوي إجمالي المصروف (${(v.total / 100).toFixed(2)}).`, `Allocation total (${(sum / 100).toFixed(2)}) does not equal the expense total (${(v.total / 100).toFixed(2)}).`);
    const count = await prisma.vehicle.count({ where: { id: { in: ids }, companyId: cid } });
    if (count !== ids.length) throw new NotFoundError();
    const nets = splitByWeights(v.net, i.allocations.map((a) => a.total));
    allocations = i.allocations.map((a, k) => ({ vehicleId: a.vehicleId, total: a.total, net: nets[k], vat: a.total - nets[k] }));
  } else {
    const veh = await prisma.vehicle.findFirst({ where: { id: i.vehicleId ?? -1, companyId: cid } });
    if (!veh) throw new DomainError('اختر السيارة أو وزّع المصروف.', 'Choose a vehicle or allocate the expense.');
    vehicleId = veh.id;
  }

  const link = await linkTo(prisma, cid, { catKey: cat.key, vehicleId, total: v.total, issueId: i.issueId, accidentId: i.accidentId }, existingId);
  return { cat, description, v, vehicleId, allocations, ...link };
}

/** المصروف ومستنده يُحفظان معًا أو لا يُحفظ شيء */
export async function createExpense(ctx: Ctx, i: ExpenseInput, files: CheckedFile[] = []) {
  requirePerm(ctx, 'expenses.create');
  const base = await validateInput(ctx, i);
  const cid = ctx.user.companyId;
  return withStoredFiles(ctx, 'expense', files, async (tx, attach) => {
    // داخل المعاملة: إرسالان معًا لا ينشئان فاتورتين، والبلاغ قد يتغيّر بعد الفحص الأول
    const d = { ...base, ...(await linkTo(tx, cid, { catKey: base.cat.key, vehicleId: base.vehicleId, total: base.v.total, issueId: i.issueId, accidentId: i.accidentId })) };
    const e = await tx.expense.create({
      data: {
        companyId: cid, vehicleId: d.vehicleId, categoryId: d.cat.id, description: d.description, source: d.issueId && d.cat.key === 'repair' ? 'ISSUE' : 'MANUAL',
        docDate: i.docDate, serviceStart: i.serviceStart, serviceEnd: i.serviceEnd, vatMode: i.vatMode, vatRateBp: i.vatMode === 'EXEMPT' ? 0 : i.vatRateBp,
        ...d.v, docException: i.hasDocument ? null : i.docException!.trim(), status: 'PENDING', overrun: d.overrun, issueId: d.issueId, accidentId: d.accidentId, estimateId: d.estimateId, createdById: ctx.user.id,
        allocations: d.allocations.length ? { create: d.allocations } : undefined,
      },
    });
    await attach(e.id);
    if (d.issueId && d.cat.key === 'repair') await tx.issueEvent.create({ data: { issueId: d.issueId, kind: 'INVOICE', toVal: String(d.v.total), note: d.overrun ? 'أعلى من التقدير المعتمد' : null, byId: ctx.user.id } });
    if (d.accidentId) await tx.accidentEvent.create({ data: { accidentId: d.accidentId, kind: 'EXPENSE', toVal: String(e.id), byId: ctx.user.id } });
    await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'expense.create', entity: 'expense', entityId: e.id, after: { ...d.v, category: d.cat.key, vehicleId: d.vehicleId, allocations: d.allocations, overrun: d.overrun } });
    await notifyByPerm(tx, cid, 'OWNER', { kind: 'approval', title: d.overrun ? 'فاتورة إصلاح أعلى من التقدير تحتاج موافقتك' : 'مصروف جديد بانتظار الاعتماد', link: '/approvals' }, ctx.user.id);
    return e;
  });
}

async function getExpense(ctx: Ctx, id: number) {
  const e = await prisma.expense.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { allocations: true, category: true } });
  if (!e) throw new NotFoundError();
  return e;
}

const changed = () => new DomainError('تغيّر المصروف بعد أن عرضته الصفحة. حدّثها وراجع المبلغ ثم أعد المحاولة.', 'The expense changed after this page showed it. Refresh, review the amount and try again.', 'CONFLICT');

/**
 * قرار واحد داخل معاملة: كل ما يُبنى عليه القرار (الحالة، والنسخة، والتجاوز، والتعارض) يُقرأ فيها.
 * كل فحص يسبق أي كتابة، فالرفض هنا لا يترك أثرًا. rev: النسخة التي عرضتها الصفحة، فلا يُعتمد مبلغ عُدّل بعدها.
 */
async function decideIn(tx: Tx, ctx: Ctx, id: number, approve: boolean, note: string, acknowledgeOverrun: boolean, rev?: number | null) {
  const e = await tx.expense.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { allocations: true } });
  if (!e) throw new NotFoundError();
  // المُعاد للمراجعة يُرفض مباشرة إذا لا حاجة لتصحيحه، ولا يُعتمد قبل التصحيح
  if (e.status !== 'PENDING' && !(e.status === 'RETURNED' && !approve)) throw new DomainError('المصروف ليس بانتظار الاعتماد.', 'Expense is not awaiting approval.', 'CONFLICT');
  if (rev != null && rev !== e.rev) throw changed();
  if (approve && e.overrun && !acknowledgeOverrun) {
    throw new DomainError('الفاتورة أعلى من التقدير المعتمد. اعتمادها يحتاج موافقة صريحة على الفرق.', 'The invoice exceeds the approved estimate. Approving it needs explicit consent to the difference.', 'OVERRUN');
  }
  if (approve && e.source === 'FUEL_PROVIDER' && (await tx.fuelTransaction.count({ where: { expenseId: id, conflictState: 'OPEN' } }))) {
    throw new DomainError('هذه العملية قد تكون مكررة أو معدّلة لدى المزوّد. احسم التعارض من صفحة الربط قبل الاعتماد.', 'This transaction may be a duplicate or an edited copy. Resolve the conflict on the Integrations page before approving.', 'FUEL_CONFLICT');
  }
  if (approve && e.vehicleId == null && e.allocations.reduce((s, x) => s + x.total, 0) !== e.total) throw new DomainError('التوزيع لا يطابق الإجمالي.', 'Allocation does not match total.');
  const r = await tx.expense.updateMany({
    where: { id, status: e.status, rev: e.rev },
    data: { status: approve ? 'APPROVED' : 'REJECTED', reviewNote: note || null, decidedById: ctx.user.id, decidedAt: new Date(), overrunApproved: approve && e.overrun ? true : undefined },
  });
  if (r.count !== 1) throw new DomainError('تم البت فيه بالفعل.', 'Already decided.', 'CONFLICT');
  await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: approve ? 'expense.approve' : 'expense.reject', entity: 'expense', entityId: id, before: { status: e.status }, after: { total: e.total, rev: e.rev, overrunConsent: approve && e.overrun }, reason: note || null });
}

/** اعتماد المالك أو رفضه. تجاوز التقدير يحتاج موافقة صريحة. */
export async function decideExpense(ctx: Ctx, id: number, approve: boolean, note?: string, acknowledgeOverrun = false, rev?: number | null) {
  requireOwner(ctx);
  const why = text(note, 500, 'الملاحظة', 'Note');
  if (!approve && !why) throw new DomainError('اكتب سبب الرفض.', 'Enter the rejection reason.');
  await prisma.$transaction((tx) => decideIn(tx, ctx, id, approve, why, acknowledgeOverrun, rev));
}

/**
 * اعتماد جماعي في معاملة واحدة: يُعتمد ما زال كما عُرض، ويُترك ما تغيّر أو بُتّ فيه مع سببه.
 * خطأ غير متوقع يلغي الدفعة كلها، فرسالة «لم يُحفظ شيء» صحيحة دائمًا.
 */
export async function approveMany(ctx: Ctx, items: { id: number; rev?: number | null }[], note: string) {
  requireOwner(ctx);
  const uniq = [...new Map(items.map((x) => [x.id, x])).values()];
  if (!uniq.length) throw new DomainError('اختر عناصر للاعتماد.', 'Select items to approve.');
  if (uniq.length > 500) throw new DomainError('الحد 500 عنصر في المرة.', 'Max 500 items at a time.');
  return prisma.$transaction(async (tx) => {
    const skipped: { id: number; ar: string; en: string }[] = [];
    let approved = 0;
    for (const x of uniq) {
      try {
        await decideIn(tx, ctx, x.id, true, note, false, x.rev);
        approved++;
      } catch (e) {
        if (!(e instanceof DomainError)) throw e;
        skipped.push({ id: x.id, ar: e.ar, en: e.en });
      }
    }
    return { approved, skipped };
  }, { timeout: 30_000 });
}

/**
 * إعادة فتح عملية وقود رُفضت بالخطأ. الوقود لا يُدخل يدويًا والمزامنة لا تعيد عملية مسجلة، فبدونها يضيع المبلغ نهائيًا.
 * ما رُفض لأنه نسخة مكررة من عملية أخرى لا يُعاد، وإلا رجع التكرار.
 */
export async function reopenFuel(ctx: Ctx, id: number, reason: string) {
  requireOwner(ctx);
  const why = text(reason, 500, 'السبب', 'Reason');
  if (why.length < 3) throw new DomainError('اكتب سبب إعادة الفتح.', 'Enter the reason for reopening.');
  await prisma.$transaction(async (tx) => {
    const e = await tx.expense.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { allocations: true, category: true, fuelTx: true } });
    if (!e) throw new NotFoundError();
    if (e.source !== 'FUEL_PROVIDER' || e.status !== 'REJECTED') throw new DomainError('إعادة الفتح لعملية وقود مرفوضة فقط.', 'Only a rejected fuel transaction can be reopened.');
    if (e.fuelTx?.conflictState === 'SAME') {
      // العملية نفسها قد تُسجَّل ثلاث مرات أو أكثر، وكل نسخة تشير إلى واحدة فقط: نتبع الروابط في الاتجاهين حتى تكتمل المجموعة
      const group = new Map<number, string | undefined>([[e.fuelTx.id, undefined]]);
      let edge = [{ id: e.fuelTx.id, conflictWithId: e.fuelTx.conflictWithId }];
      while (edge.length) {
        const next = await tx.fuelTransaction.findMany({ where: { companyId: ctx.user.companyId, id: { notIn: [...group.keys()] }, OR: [{ id: { in: edge.map((f) => f.conflictWithId).filter((n): n is number => n != null) } }, { conflictState: { in: ['SAME', 'OPEN'] }, conflictWithId: { in: edge.map((f) => f.id) } }] }, select: { id: true, conflictState: true, conflictWithId: true, expense: { select: { status: true } } } });
        for (const f of next) group.set(f.id, f.expense?.status);
        edge = next.map((f) => ({ id: f.id, conflictWithId: f.conflictState === 'SAME' ? f.conflictWithId : null }));
      }
      group.delete(e.fuelTx.id);
      if (!group.size || [...group.values()].some((st) => st !== 'REJECTED')) throw new DomainError('رُفضت لأنها نسخة مكررة من عملية أخرى مسجلة. إعادتها تحسب المبلغ مرتين.', 'It was rejected as a duplicate of another recorded transaction. Reopening it would count the amount twice.', 'DUPLICATE');
    }
    const r = await tx.expense.updateMany({ where: { id, status: 'REJECTED', rev: e.rev }, data: { status: 'PENDING', rev: { increment: 1 }, decidedById: null, decidedAt: null, reviewNote: null } });
    if (r.count !== 1) throw changed();
    await tx.expenseRevision.create({ data: { expenseId: id, before: snapshot(e), reason: why, byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'expense.reopen', entity: 'expense', entityId: id, before: { status: 'REJECTED', reviewNote: e.reviewNote }, after: { status: 'PENDING' }, reason: why });
  });
}

/** إعادة مصروف معتمد للمراجعة: يخرج من الحساب حتى يُعتمد تصحيحه. للمالك افتراضيًا، ولمن منحه المالك الصلاحية. */
export async function returnForReview(ctx: Ctx, id: number, reason: string) {
  requirePerm(ctx, 'expenses.return');
  const e = await getExpense(ctx, id);
  if (e.status !== 'APPROVED') throw new DomainError('يمكن إعادة المصروف المعتمد فقط.', 'Only approved expenses can be returned.');
  if (text(reason, 500, 'السبب', 'Reason').length < 3) throw new DomainError('اكتب سبب الإعادة.', 'Enter the reason.');
  await prisma.$transaction(async (tx) => {
    const r = await tx.expense.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'RETURNED', reviewNote: reason.trim() } });
    if (r.count !== 1) throw new DomainError('تغيّرت الحالة.', 'State changed.', 'CONFLICT');
    await tx.expenseRevision.create({ data: { expenseId: id, before: snapshot(e), reason: reason.trim(), byId: ctx.user.id } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'expense.return', entity: 'expense', entityId: id, before: { status: 'APPROVED', total: e.total }, after: { status: 'RETURNED' }, reason });
  });
}

function snapshot(e: Awaited<ReturnType<typeof getExpense>>) {
  return JSON.stringify({ status: e.status, vehicleId: e.vehicleId, description: e.description, docDate: e.docDate, serviceStart: e.serviceStart, serviceEnd: e.serviceEnd, vatMode: e.vatMode, vatRateBp: e.vatRateBp, net: e.net, vat: e.vat, total: e.total, allocations: e.allocations.map((a) => ({ vehicleId: a.vehicleId, total: a.total })) });
}

/** الإيجار والوقود: النوع والسيارة ثابتان، والمبلغ والفترة يُتحقق منهما كأي مصروف، مع حدود العقد أو يوم التعبئة */
async function validateLocked(e: Awaited<ReturnType<typeof getExpense>>, i: { docDate: string; serviceStart: string; serviceEnd: string; vatMode: VatMode; vatRateBp: number; amount: number }) {
  const v = checkAmounts(i, e.source === 'CONTRACT' && !!e.contractId);
  if (e.source === 'FUEL_PROVIDER' && i.serviceStart !== i.serviceEnd) throw new DomainError('عملية الوقود ليوم واحد. اكتب اليوم نفسه في البداية والنهاية.', 'A fuel transaction is for one day. Use the same start and end day.');
  if (e.source === 'FUEL_PROVIDER') {
    const tx = await prisma.fuelTransaction.findUnique({ where: { expenseId: e.id }, select: { at: true } });
    if (tx && dayOf(tx.at) !== i.serviceStart) throw new DomainError(`يوم الخدمة هو يوم التعبئة عند المزوّد (${dayOf(tx.at)}).`, `The service day is the provider's fuelling day (${dayOf(tx.at)}).`);
  }
  if (e.source === 'CONTRACT' && e.contractId) {
    const c = await prisma.contract.findUniqueOrThrow({ where: { id: e.contractId } });
    if (overlapDays(i.serviceStart, i.serviceEnd, c.startDate, c.endDate) !== daysInclusive(i.serviceStart, i.serviceEnd)) throw new DomainError('فترة الخدمة خارج مدة العقد.', 'Service period is outside the contract term.');
  }
  return v;
}

/** تصحيح مصروف معلّق أو مُعاد للمراجعة. يعود للاعتماد ويحفظ القيمة السابقة. */
export async function correctExpense(ctx: Ctx, id: number, i: Omit<ExpenseInput, 'categoryId' | 'hasDocument'> & { reason: string }, rev?: number | null) {
  requirePerm(ctx, 'expenses.create');
  const e = await getExpense(ctx, id);
  // النسخة التي عرضتها الصفحة: نموذج قديم لا يكتب فوق تصحيح أحدث منه
  if (rev != null && rev !== e.rev) throw changed();
  if (!['PENDING', 'RETURNED'].includes(e.status)) throw new DomainError('أعد المصروف للمراجعة أولًا.', 'Return the expense for review first.');
  if (text(i.reason, 500, 'السبب', 'Reason').length < 3) throw new DomainError('اكتب سبب التعديل.', 'Enter the reason for the change.');
  const isLocked = e.category.key === 'rent' || e.category.key === 'fuel';
  const d = isLocked
    ? { v: await validateLocked(e, i), vehicleId: e.vehicleId, allocations: [], overrun: false, estimateId: e.estimateId, description: text(i.description, 300, 'الوصف', 'Description') || e.description }
    : await validateInput(ctx, { ...i, categoryId: e.categoryId, hasDocument: !!e.docAttachmentId || !!(await prisma.attachment.count({ where: { entity: 'expense', entityId: id } })) || !!e.docException || !!i.docException, issueId: e.issueId, accidentId: e.accidentId }, id);
  await prisma.$transaction(async (tx) => {
    if (e.source === 'CONTRACT') await assertNoRentOverlap(tx, ctx.user.companyId, e.vehicleId!, i.serviceStart, i.serviceEnd, id);
    // النسخة نفسها التي بُني عليها التصحيح: اعتماد أو تصحيح آخر سبقه يوقفه
    const mine = await tx.expense.updateMany({ where: { id, status: e.status, rev: e.rev }, data: { rev: { increment: 1 } } });
    if (mine.count !== 1) throw changed();
    if (!isLocked) Object.assign(d, await linkTo(tx, ctx.user.companyId, { catKey: e.category.key, vehicleId: d.vehicleId, total: d.v.total, issueId: e.issueId, accidentId: e.accidentId }, id));
    await tx.expenseRevision.create({ data: { expenseId: id, before: snapshot(e), reason: i.reason.trim(), byId: ctx.user.id } });
    await tx.expenseAllocation.deleteMany({ where: { expenseId: id } });
    await tx.expense.update({
      where: { id },
      data: {
        description: d.description, docDate: i.docDate, serviceStart: i.serviceStart, serviceEnd: i.serviceEnd, vatMode: i.vatMode, vatRateBp: i.vatMode === 'EXEMPT' ? 0 : i.vatRateBp,
        ...d.v, vehicleId: d.vehicleId, status: 'PENDING', overrun: d.overrun, overrunApproved: false, estimateId: d.estimateId,
        docException: i.docException?.trim() || undefined, decidedById: null, decidedAt: null,
        allocations: d.allocations.length ? { create: d.allocations } : undefined,
      },
    });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'expense.correct', entity: 'expense', entityId: id, before: JSON.parse(snapshot(e)), after: { ...d.v, serviceStart: i.serviceStart, serviceEnd: i.serviceEnd }, reason: i.reason });
    await notifyByPerm(tx, ctx.user.companyId, 'OWNER', { kind: 'approval', title: 'تصحيح مصروف بانتظار الاعتماد', link: '/approvals' }, ctx.user.id);
  });
}

export async function createSettlement(ctx: Ctx, i: { vehicleId: number; kind: string; source: string; reason: string; serviceStart: string; serviceEnd: string; amount: number }, files: CheckedFile[] = []) {
  requirePerm(ctx, 'expenses.create');
  const v = await prisma.vehicle.findFirst({ where: { id: i.vehicleId, companyId: ctx.user.companyId } });
  if (!v) throw new NotFoundError();
  if (i.kind !== 'DISCOUNT' && i.kind !== 'REFUND') throw new DomainError('اختر نوع التسوية.', 'Choose the settlement type.');
  if (!i.source?.trim() || !i.reason?.trim()) throw new DomainError('المصدر والسبب مطلوبان.', 'Source and reason are required.');
  text(i.source, 200, 'المصدر', 'Source'); text(i.reason, 500, 'السبب', 'Reason');
  if (!isServicePeriod(i.serviceStart, i.serviceEnd)) throw badPeriod();
  if (!Number.isInteger(i.amount) || i.amount <= 0) throw new DomainError('المبلغ مطلوب.', 'Amount is required.');
  if (i.amount > MAX_AMOUNT) throw amountTooBig();
  return withStoredFiles(ctx, 'settlement', files, async (tx, attach) => {
    const s = await tx.settlement.create({ data: { companyId: ctx.user.companyId, vehicleId: v.id, kind: i.kind, source: i.source.trim(), reason: i.reason.trim(), serviceStart: i.serviceStart, serviceEnd: i.serviceEnd, amount: i.amount, createdById: ctx.user.id } });
    await attach(s.id);
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'settlement.create', entity: 'settlement', entityId: s.id, after: i });
    await notifyByPerm(tx, ctx.user.companyId, 'OWNER', { kind: 'approval', title: 'تسوية بانتظار الاعتماد', link: '/approvals' }, ctx.user.id);
    return s;
  });
}

export async function decideSettlement(ctx: Ctx, id: number, approve: boolean, note?: string) {
  requireOwner(ctx);
  const s = await prisma.settlement.findFirst({ where: { id, companyId: ctx.user.companyId } });
  if (!s) throw new NotFoundError();
  if (s.status !== 'PENDING') throw new DomainError('تم البت فيها.', 'Already decided.');
  if (!text(note, 500, 'الملاحظة', 'Note') && !approve) throw new DomainError('اكتب سبب الرفض.', 'Enter the rejection reason.');
  await prisma.$transaction(async (tx) => {
    const r = await tx.settlement.updateMany({ where: { id, status: 'PENDING' }, data: { status: approve ? 'APPROVED' : 'REJECTED', decidedById: ctx.user.id, decidedAt: new Date(), decisionNote: note?.trim() || null } });
    if (r.count !== 1) throw new DomainError('تم البت فيها.', 'Already decided.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: approve ? 'settlement.approve' : 'settlement.reject', entity: 'settlement', entityId: id, after: { amount: s.amount }, reason: note || null });
  });
}

/**
 * إلغاء تسوية اعتُمدت بالخطأ: تخرج من الحساب ويبقى سجلها وسببه، ثم تُسجَّل الصحيحة من جديد.
 * الصلاحية نفسها التي تعيد المصروف المعتمد للمراجعة.
 */
export async function voidSettlement(ctx: Ctx, id: number, reason: string) {
  requirePerm(ctx, 'expenses.return');
  const why = text(reason, 500, 'السبب', 'Reason');
  if (why.length < 3) throw new DomainError('اكتب سبب الإلغاء.', 'Enter the reason for voiding.');
  await prisma.$transaction(async (tx) => {
    const s = await tx.settlement.findFirst({ where: { id, companyId: ctx.user.companyId } });
    if (!s) throw new NotFoundError();
    const r = await tx.settlement.updateMany({ where: { id, status: 'APPROVED' }, data: { status: 'REJECTED', decisionNote: `أُلغيت بعد الاعتماد: ${why}`, decidedById: ctx.user.id, decidedAt: new Date() } });
    if (r.count !== 1) throw new DomainError('يمكن إلغاء التسوية المعتمدة فقط.', 'Only an approved settlement can be voided.', 'CONFLICT');
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'settlement.void', entity: 'settlement', entityId: id, before: { status: 'APPROVED', amount: s.amount }, after: { status: 'REJECTED' }, reason: why });
  });
}
