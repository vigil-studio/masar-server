import { canSeeRent } from '@/lib/perms';
import 'server-only';
import { prisma } from '@/lib/db';
import { requireOwner, requirePerm, type Ctx } from '@/lib/auth';
import { NotFoundError, ForbiddenError, DomainError } from '@/lib/errors';
import { isDay, parsePeriod, todayRiyadh } from '@/lib/time';
import type { Prisma } from '@prisma/client';
import { computeCosts, sumCosts, type VehicleCost } from '@/server/costs';
import { alertsFor } from '@/server/alerts';
import { vehiclesWithCustody, fleetCounts } from '@/server/views';
import { fleetReadings, latestReading } from '@/server/odometer';
import { documentCounts } from '@/server/documents';
import { decideExpense } from '@/server/expenses';

/** تحويلات JSON للواجهة المنفصلة. المبالغ بالهللات (أعداد صحيحة) كما في الخادم. */
export function period(url: URL) {
  const from = url.searchParams.get('from') ?? undefined;
  const to = url.searchParams.get('to') ?? undefined;
  if ((from && !isDay(from)) || (to && !isDay(to))) throw new DomainError('تاريخ غير صحيح.', 'Invalid date.', 'BAD_DATE');
  return parsePeriod({ from, to });
}

export async function me(ctx: Ctx) {
  const company = await prisma.company.findUniqueOrThrow({ where: { id: ctx.user.companyId } });
  return {
    user: { id: ctx.user.id, name: ctx.user.name, phone: ctx.user.phone, driverCode: ctx.user.driverCode, mustChangePassword: ctx.user.mustChangePassword, locale: ctx.user.locale },
    kind: ctx.kind, roleName: ctx.roleName, perms: [...ctx.perms].sort(),
    company: { name: company.name, nameEn: company.nameEn, isDemo: company.isDemo },
  };
}

function costJson(c: VehicleCost | undefined) {
  if (!c) return null;
  return { rent: c.rent, fuel: c.fuel, repair: c.repair, other: c.other, settlements: c.settlements, net: c.net, pending: c.pending, perOrder: c.perOrder, orders: { status: c.orders.status, matched: c.orders.matched, reasons: c.orders.reasons, notes: c.orders.notes, through: c.orders.through, net: c.orders.net } };
}

export async function dashboard(ctx: Ctx, url: URL) {
  requirePerm(ctx, 'vehicles.view');
  const { from, to } = period(url);
  const vs = await vehiclesWithCustody(ctx);
  const canCost = ctx.perms.has('costs.view');
  const costs = canCost ? await computeCosts(ctx.user.companyId, from, to) : null;
  const sum = costs ? sumCosts([...costs.values()]) : null;
  const cid = ctx.user.companyId;
  const [alerts, accidents, docs] = await Promise.all([
    alertsFor(ctx),
    ctx.perms.has('accidents.view') ? prisma.accident.count({ where: { companyId: cid, status: { not: 'CLOSED' } } }) : null,
    ctx.perms.has('documents.view') ? documentCounts(cid) : null,
  ]);
  return {
    from, to,
    attention: { accidents, documents: docs ? { expired: docs.EXPIRED, expiring: docs.EXPIRING } : null },
    fleet: fleetCounts(vs),
    // archivedNet: جزء من net يخص سيارات مؤرشفة لا تظهر في القائمة، فمجموع القائمة + archivedNet = net
    totals: sum && costs ? { net: sum.net, pending: { count: sum.pendingCount, amount: sum.pending }, archivedNet: sum.net - vs.reduce((a, v) => a + (costs.get(v.id)?.net ?? 0), 0) } : null,
    alerts: alerts.map((a) => ({ kind: a.kind, vehicleId: a.vehicleId, severity: a.severity, ar: a.ar, en: a.en })),
    vehicles: vs.map((v) => ({
      id: v.id, code: v.code, plate: v.plate, make: v.make, model: v.model, opStatus: v.opStatus,
      custody: v.custody ? { status: v.custody.status, driver: v.custody.driver.name, driverCode: v.custody.driver.driverCode } : null,
      cost: costs ? costJson(costs.get(v.id)) : null,
    })),
  };
}

export async function vehicle(ctx: Ctx, id: number, url: URL) {
  requirePerm(ctx, 'vehicles.view');
  const { from, to } = period(url);
  const v = await prisma.vehicle.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { custodies: { where: { status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { driver: true } } } });
  if (!v) throw new NotFoundError();
  const reading = await latestReading(prisma, v.id);
  const cost = ctx.perms.has('costs.view') ? (await computeCosts(ctx.user.companyId, from, to, [v.id])).get(v.id) : undefined;
  const c = v.custodies[0];
  // إضافات لملف السيارة (حقول جديدة فقط؛ الحقول السابقة كما هي). كل جزء يظهر حسب صلاحيته في الخادم.
  const today = todayRiyadh();
  let contract = null;
  if (ctx.perms.has('contracts.view')) {
    const link = await prisma.contractVehicle.findFirst({
      where: { vehicleId: v.id, contract: { archived: false, startDate: { lte: to }, endDate: { gte: from } } },
      include: { contract: { include: { office: true, services: true } } }, orderBy: { contract: { startDate: 'desc' } },
    });
    if (link) contract = contractJson(link, today, canSeeRent(ctx.perms));
  }
  const issues = ctx.perms.has('issues.view')
    ? (await prisma.issue.findMany({ where: { vehicleId: v.id, companyId: ctx.user.companyId }, include: { stage: true }, orderBy: { createdAt: 'desc' }, take: 6 }))
        .map(issueJson)
    : null;
  const custodyHistory = (await prisma.custody.findMany({ where: { vehicleId: v.id }, include: { driver: true }, orderBy: { assignedAt: 'desc' }, take: 6 }))
    .map((h) => ({ status: h.status, driver: h.driver.name, driverCode: h.driver.driverCode, startAt: h.startAt?.toISOString() ?? null, endAt: h.endAt?.toISOString() ?? null, assignedAt: h.assignedAt.toISOString() }));
  return {
    from, to,
    vehicle: { id: v.id, code: v.code, plate: v.plate, make: v.make, model: v.model, year: v.year, ownership: v.ownership, opStatus: v.opStatus },
    custody: c ? { status: c.status, driver: c.driver.name, driverCode: c.driver.driverCode } : null,
    odometer: reading ? { value: reading.value, at: reading.at.toISOString() } : null,
    cost: costJson(cost),
    contract, issues, custodyHistory,
  };
}

/**
 * ملفات كل السيارات للفترة في طلب واحد. الواجهة المنفصلة كانت تطلب ملف كل سيارة وحدها، أي 300 طلب لأسطول من 300 سيارة.
 * الشكل نفسه كما في vehicle() بلا سجل العهد (يُطلب مع ملف السيارة). البلاغات: المفتوحة كلها، والمغلقة لآخر 180 يومًا.
 */
export async function vehicles(ctx: Ctx, url: URL) {
  requirePerm(ctx, 'vehicles.view');
  const { from, to } = period(url), cid = ctx.user.companyId, today = todayRiyadh();
  const since = new Date(Date.now() - 180 * 86_400_000);
  const [vs, costs, readings, links, issues] = await Promise.all([
    vehiclesWithCustody(ctx),
    ctx.perms.has('costs.view') ? computeCosts(cid, from, to) : null,
    fleetReadings(cid),
    ctx.perms.has('contracts.view') ? prisma.contractVehicle.findMany({ where: { contract: { companyId: cid, archived: false, startDate: { lte: to }, endDate: { gte: from } } }, include: { contract: { include: { office: true, services: true } } }, orderBy: { contract: { startDate: 'desc' } } }) : null,
    ctx.perms.has('issues.view') ? prisma.issue.findMany({ where: { companyId: cid, OR: [{ stage: { kind: { in: ['OPEN', 'WORKING'] } } }, { createdAt: { gte: since } }] }, include: { stage: true }, orderBy: { createdAt: 'desc' } }) : null,
  ]);
  const linkOf = new Map<number, NonNullable<typeof links>[number]>();
  for (const l of links ?? []) if (!linkOf.has(l.vehicleId)) linkOf.set(l.vehicleId, l);
  const issuesOf = new Map<number, NonNullable<typeof issues>>();
  for (const i of issues ?? []) (issuesOf.get(i.vehicleId) ?? issuesOf.set(i.vehicleId, []).get(i.vehicleId)!).push(i);
  return {
    from, to,
    items: vs.map((v) => {
      const l = linkOf.get(v.id), r = readings.get(v.id)?.last;
      return {
        from, to,
        vehicle: { id: v.id, code: v.code, plate: v.plate, make: v.make, model: v.model, year: v.year, ownership: v.ownership, opStatus: v.opStatus },
        custody: v.custody ? { status: v.custody.status, driver: v.custody.driver.name, driverCode: v.custody.driver.driverCode } : null,
        odometer: r ? { value: r.value, at: r.at.toISOString() } : null,
        cost: costs ? costJson(costs.get(v.id)) : null,
        contract: l ? contractJson(l, today, canSeeRent(ctx.perms)) : null,
        issues: issues ? (issuesOf.get(v.id) ?? []).map(issueJson) : null,
      };
    }),
  };
}

type Link = Prisma.ContractVehicleGetPayload<{ include: { contract: { include: { office: true; services: true } } } }>;
/** مبلغ الإيجار يظهر حسب canSeeRent فقط */
function contractJson(link: Link, today: string, canCost: boolean) {
  const k = link.contract;
  return {
    number: k.number, office: k.office.name, startDate: k.startDate, endDate: k.endDate, pricingBasis: k.pricingBasis,
    rentAmount: canCost ? link.rentAmount : null, kmLimit: k.kmLimit, kmLimitScope: k.kmLimitScope, startOdometer: link.startOdometer,
    active: k.startDate <= today && k.endDate >= today,
    services: k.services.map((s) => ({ type: s.type, label: s.label, terms: s.terms })),
  };
}
const issueJson = (i: Prisma.IssueGetPayload<{ include: { stage: true } }>) => ({ id: i.id, number: i.number, type: i.type, description: i.description, unusable: i.unusable, stage: { ar: i.stage.nameAr, en: i.stage.nameEn, kind: i.stage.kind }, createdAt: i.createdAt.toISOString() });

export async function approvals(ctx: Ctx) {
  requireOwner(ctx);
  const cid = ctx.user.companyId;
  const expenses = await prisma.expense.findMany({ where: { companyId: cid, status: 'PENDING' }, include: { category: true, vehicle: true }, orderBy: [{ serviceStart: 'asc' }, { id: 'asc' }], take: 500 });
  const expensesTotal = await prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } });
  const authors = new Map((await prisma.user.findMany({ where: { id: { in: [...new Set(expenses.map((e) => e.createdById))] } }, select: { id: true, name: true } })).map((u) => [u.id, u.name]));
  const ests = new Map((await prisma.repairEstimate.findMany({ where: { id: { in: expenses.map((e) => e.estimateId).filter(Boolean) as number[] } } })).map((e) => [e.id, e.amount]));
  const [estimates, settlements] = await Promise.all([
    prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } }),
    prisma.settlement.count({ where: { companyId: cid, status: 'PENDING' } }),
  ]);
  return {
    expenses: expenses.map((e) => ({
      id: e.id, category: { ar: e.category.nameAr, en: e.category.nameEn }, vehicle: e.vehicle ? e.vehicle.code : null, description: e.description, source: e.source,
      serviceStart: e.serviceStart, serviceEnd: e.serviceEnd, net: e.net, vat: e.vat, total: e.total, overrun: e.overrun, estimate: e.estimateId ? ests.get(e.estimateId) ?? null : null,
      // إضافات للمراجعة: حالة المستند ومن سجّل المصروف
      rev: e.rev, docDate: e.docDate, hasDocument: e.docAttachmentId != null, docException: e.docException, vatRateBp: e.vatRateBp, createdBy: authors.get(e.createdById) ?? null, createdAt: e.createdAt.toISOString(),
    })),
    expensesTotal, // العدد الكلي؛ القائمة بحد 500 الأقدم أولًا
    otherPending: { estimates, settlements },
  };
}

export async function decide(ctx: Ctx, id: number, b: { decision?: unknown; note?: unknown; acknowledgeOverrun?: unknown; rev?: unknown }) {
  if (b.decision !== 'approve' && b.decision !== 'reject') throw new DomainError('القرار غير صحيح.', 'Invalid decision.', 'BAD_DECISION');
  const note = typeof b.note === 'string' ? b.note.slice(0, 500) : undefined;
  if (b.rev !== undefined && b.rev !== null && !Number.isInteger(b.rev)) throw new DomainError('رقم النسخة غير صحيح.', 'Invalid revision number.', 'BAD_REV');
  // rev اختياري للتوافق: من يرسله يُرفض قراره إن تغيّر المصروف بعد عرضه
  await decideExpense(ctx, id, b.decision === 'approve', note, b.acknowledgeOverrun === true, b.rev as number | undefined);
  const e = await prisma.expense.findUniqueOrThrow({ where: { id } });
  return { id, status: e.status };
}

export async function driverHome(ctx: Ctx) {
  if (ctx.kind !== 'DRIVER') throw new ForbiddenError();
  const c = await prisma.custody.findFirst({ where: { driverId: ctx.user.id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { vehicle: true } });
  const reading = c ? await latestReading(prisma, c.vehicleId) : null;
  const openIssues = await prisma.issue.count({ where: { reporterId: ctx.user.id, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
  const issues = (await prisma.issue.findMany({ where: { reporterId: ctx.user.id }, include: { stage: true, vehicle: true }, orderBy: { createdAt: 'desc' }, take: 5 }))
    .map((i) => ({ id: i.id, number: i.number, type: i.type, description: i.description, vehicle: i.vehicle.code, stage: { ar: i.stage.nameAr, en: i.stage.nameEn, kind: i.stage.kind }, createdAt: i.createdAt.toISOString() }));
  return {
    custody: c ? { status: c.status, vehicle: { code: c.vehicle.code, plate: c.vehicle.plate, make: c.vehicle.make, model: c.vehicle.model } } : null,
    odometer: reading ? { value: reading.value, at: reading.at.toISOString() } : null,
    openIssues, issues,
  };
}
