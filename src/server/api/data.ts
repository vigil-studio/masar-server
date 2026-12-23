import 'server-only';
import { prisma } from '@/lib/db';
import { requireOwner, requirePerm, type Ctx } from '@/lib/auth';
import { NotFoundError, ForbiddenError, DomainError } from '@/lib/errors';
import { isDay, parsePeriod } from '@/lib/time';
import { computeCosts, type VehicleCost } from '@/server/costs';
import { computeAlerts } from '@/server/alerts';
import { vehiclesWithCustody, fleetCounts } from '@/server/views';
import { latestReading } from '@/server/odometer';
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
  return { rent: c.rent, fuel: c.fuel, repair: c.repair, other: c.other, settlements: c.settlements, net: c.net, pending: c.pending, perOrder: c.perOrder, orders: { status: c.orders.status, matched: c.orders.matched, reasons: c.orders.reasons } };
}

export async function dashboard(ctx: Ctx, url: URL) {
  requirePerm(ctx, 'vehicles.view');
  const { from, to } = period(url);
  const vs = await vehiclesWithCustody(ctx);
  const canCost = ctx.perms.has('costs.view');
  const costs = canCost ? await computeCosts(ctx.user.companyId, from, to) : null;
  let net = 0, pendingCount = 0, pendingAmount = 0;
  if (costs) for (const c of costs.values()) { net += c.net; pendingCount += c.pending.count; pendingAmount += c.pending.amount; }
  const alerts = await computeAlerts(ctx.user.companyId);
  return {
    from, to,
    fleet: fleetCounts(vs),
    totals: costs ? { net, pending: { count: pendingCount, amount: pendingAmount } } : null,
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
  const today = new Date().toISOString().slice(0, 10);
  let contract = null;
  if (ctx.perms.has('contracts.view')) {
    const link = await prisma.contractVehicle.findFirst({
      where: { vehicleId: v.id, contract: { archived: false, startDate: { lte: to }, endDate: { gte: from } } },
      include: { contract: { include: { office: true, services: true } } }, orderBy: { contract: { startDate: 'desc' } },
    });
    if (link) {
      const k = link.contract;
      contract = {
        number: k.number, office: k.office.name, startDate: k.startDate, endDate: k.endDate, pricingBasis: k.pricingBasis,
        rentAmount: link.rentAmount, kmLimit: k.kmLimit, kmLimitScope: k.kmLimitScope, startOdometer: link.startOdometer,
        active: k.startDate <= today && k.endDate >= today,
        services: k.services.map((s) => ({ type: s.type, label: s.label, terms: s.terms })),
      };
    }
  }
  const issues = ctx.perms.has('issues.view')
    ? (await prisma.issue.findMany({ where: { vehicleId: v.id, companyId: ctx.user.companyId }, include: { stage: true }, orderBy: { createdAt: 'desc' }, take: 6 }))
        .map((i) => ({ id: i.id, number: i.number, type: i.type, description: i.description, unusable: i.unusable, stage: { ar: i.stage.nameAr, en: i.stage.nameEn, kind: i.stage.kind }, createdAt: i.createdAt.toISOString() }))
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
      docDate: e.docDate, hasDocument: e.docAttachmentId != null, docException: e.docException, vatRateBp: e.vatRateBp, createdBy: authors.get(e.createdById) ?? null, createdAt: e.createdAt.toISOString(),
    })),
    expensesTotal, // العدد الكلي؛ القائمة بحد 500 الأقدم أولًا
    otherPending: { estimates, settlements },
  };
}

export async function decide(ctx: Ctx, id: number, b: { decision?: unknown; note?: unknown; acknowledgeOverrun?: unknown }) {
  if (b.decision !== 'approve' && b.decision !== 'reject') throw new DomainError('القرار غير صحيح.', 'Invalid decision.', 'BAD_DECISION');
  const note = typeof b.note === 'string' ? b.note.slice(0, 500) : undefined;
  await decideExpense(ctx, id, b.decision === 'approve', note, b.acknowledgeOverrun === true);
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
