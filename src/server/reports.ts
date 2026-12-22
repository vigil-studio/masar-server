import 'server-only';
import { prisma } from '@/lib/db';
import type { Ctx } from '@/lib/auth';
import { ForbiddenError } from '@/lib/errors';
import { dayStart, dayEndExclusive, overlapMs, dayOf } from '@/lib/time';
import { fmtDay, fmtTime, type Locale } from '@/lib/i18n';
import { computeCosts, sumCosts } from './costs';
import { OWNERSHIP, PRICING, KM_SCOPE, CUSTODY_STATUS, ISSUE_TYPE, COVERAGE, lbl } from '@/lib/labels';

export const REPORT_TYPES = ['costs', 'contracts', 'custody', 'issues', 'downtime'] as const;
export type ReportType = (typeof REPORT_TYPES)[number];
export type Col = { key: string; label: string; kind: 'text' | 'sar' | 'int' | 'hours' };
export type Cell = string | number | null;
export type Report = { type: ReportType; title: string; from: string; to: string; columns: Col[]; rows: Cell[][]; totals?: Cell[]; notes: string[] };

export function reportTitle(type: ReportType, locale: Locale) {
  const m: Record<ReportType, [string, string]> = { costs: ['تقرير التكاليف', 'Costs report'], contracts: ['تقرير العقود', 'Contracts report'], custody: ['تقرير العهد', 'Custody report'], issues: ['تقرير البلاغات', 'Issues report'], downtime: ['تقرير التوقف', 'Downtime report'] };
  return locale === 'ar' ? m[type][0] : m[type][1];
}
export function canRunReport(ctx: Ctx, type: ReportType) {
  if (!ctx.perms.has('reports.view')) return false;
  if (type === 'costs' && !ctx.perms.has('costs.view')) return false;
  return true;
}

/** يبني التقرير على الخادم بنفس المرشحات والصلاحيات، ويُستخدم للعرض والتصدير معًا */
export async function buildReport(ctx: Ctx, type: ReportType, from: string, to: string, locale: Locale, vehicleIds?: number[]): Promise<Report> {
  if (!canRunReport(ctx, type)) throw new ForbiddenError();
  const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const cid = ctx.user.companyId;
  const canCost = ctx.perms.has('costs.view');
  const vWhere = { companyId: cid, ...(vehicleIds?.length ? { id: { in: vehicleIds } } : {}) };
  const vehicles = await prisma.vehicle.findMany({ where: vWhere, orderBy: { code: 'asc' } });
  const vIds = vehicles.map((v) => v.id);
  const vMap = new Map(vehicles.map((v) => [v.id, v]));
  const base = { type, title: reportTitle(type, locale), from, to };
  const pStart = dayStart(from), pEnd = dayEndExclusive(to);

  if (type === 'costs') {
    const costs = await computeCosts(cid, from, to, vIds);
    const cols: Col[] = [
      { key: 'code', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'plate', label: t('اللوحة', 'Plate'), kind: 'text' }, { key: 'own', label: t('الملكية', 'Ownership'), kind: 'text' },
      { key: 'rent', label: t('الإيجار', 'Rent'), kind: 'sar' }, { key: 'fuel', label: t('الوقود', 'Fuel'), kind: 'sar' }, { key: 'repair', label: t('إصلاح غير مشمول', 'Non-covered repair'), kind: 'sar' },
      { key: 'other', label: t('مصاريف أخرى', 'Other'), kind: 'sar' }, { key: 'settle', label: t('تسويات مخصومة', 'Settlements deducted'), kind: 'sar' }, { key: 'net', label: t('صافي التكلفة المعتمدة', 'Net approved cost'), kind: 'sar' },
      { key: 'pending', label: t('بانتظار الاعتماد (غير محسوب)', 'Pending (not counted)'), kind: 'sar' }, { key: 'down', label: t('ساعات التوقف', 'Downtime hours'), kind: 'hours' },
      { key: 'orders', label: t('طلبات مطابقة', 'Matched orders'), kind: 'int' }, { key: 'per', label: t('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة', 'Vehicle cost per order, before driver wages, incl. VAT'), kind: 'sar' }, { key: 'state', label: t('حالة المؤشر', 'Indicator status'), kind: 'text' },
    ];
    const list = vehicles.map((v) => costs.get(v.id)!).filter(Boolean);
    const st = (s: string) => ({ OK: t('مكتمل', 'Complete'), NO_ORDERS: t('لا توجد طلبات', 'No orders'), NO_REPORT: t('لا يوجد تقرير طلبات', 'No order report'), INCOMPLETE: t('بيانات الطلبات ناقصة', 'Orders data incomplete') } as Record<string, string>)[s] ?? s;
    const rows = list.map((c) => { const v = vMap.get(c.vehicleId)!; return [v.code, v.plate, lbl(OWNERSHIP, v.ownership, locale), c.rent, c.fuel, c.repair, c.other, c.settlements ? -c.settlements : 0, c.net, c.pending.amount, Math.round(c.downtimeMs / 3600_000), c.orders.matched, c.perOrder, st(c.orders.status)]; });
    const s = sumCosts(list);
    return { ...base, columns: cols, rows, totals: [t('الإجمالي', 'Total'), '', '', s.rent, s.fuel, s.repair, s.other, s.settlements ? -s.settlements : 0, s.net, s.pending, Math.round(s.downtimeMs / 3600_000), list.reduce((a, c) => a + c.orders.matched, 0), null, ''], notes: [
      t('المعتمد فقط يدخل التكلفة. المصاريف تُنسب لفترة الخدمة وتوزّع على أيامها.', 'Only approved items count. Expenses are attributed to their service period and spread over its days.'),
      t('المبالغ بالريال السعودي شاملة ضريبة القيمة المضافة. المؤشر ليس ربحًا ولا تكلفة تشغيل الشركة الكاملة.', 'Amounts in SAR including VAT. The indicator is not profit nor total company operating cost.'),
    ] };
  }
  if (type === 'contracts') {
    const cs = await prisma.contract.findMany({ where: { companyId: cid, startDate: { lte: to }, endDate: { gte: from }, ...(vehicleIds?.length ? { vehicles: { some: { vehicleId: { in: vehicleIds } } } } : {}) }, include: { office: true, vehicles: { include: { vehicle: true } }, services: true }, orderBy: { endDate: 'asc' } });
    const cols: Col[] = [
      { key: 'n', label: t('العقد', 'Contract'), kind: 'text' }, { key: 'o', label: t('المكتب', 'Office'), kind: 'text' }, { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' },
      { key: 's', label: t('البداية', 'Start'), kind: 'text' }, { key: 'e', label: t('النهاية', 'End'), kind: 'text' }, { key: 'p', label: t('أساس التسعير', 'Pricing basis'), kind: 'text' },
      ...(canCost ? [{ key: 'r', label: t('الإيجار', 'Rent'), kind: 'sar' as const }] : []), { key: 'k', label: t('حد الكيلومترات', 'Km limit'), kind: 'text' }, { key: 'sv', label: t('الخدمات', 'Services'), kind: 'text' }, { key: 'c', label: t('التسعير مؤكد؟', 'Pricing confirmed?'), kind: 'text' },
    ];
    const rows: Cell[][] = [];
    for (const c of cs) for (const cv of c.vehicles) {
      if (vehicleIds?.length && !vehicleIds.includes(cv.vehicleId)) continue;
      rows.push([c.number, c.office.name, cv.vehicle.code, fmtDay(c.startDate, locale), fmtDay(c.endDate, locale), lbl(PRICING, c.pricingBasis, locale), ...(canCost ? [cv.rentAmount] : []), c.kmLimit ? `${c.kmLimit} — ${lbl(KM_SCOPE, c.kmLimitScope, locale)}` : '—', String(c.services.length), c.pricingConfirmed ? t('نعم', 'Yes') : t('لا — افتراض تجريبي', 'No — demo assumption')]);
    }
    return { ...base, columns: cols, rows, notes: [t('أساس التسعير في البيانات التجريبية افتراض يحتاج تأكيدًا من الجهة.', 'The pricing basis in demo data is an assumption to be confirmed.')] };
  }
  if (type === 'custody') {
    const list = await prisma.custody.findMany({ where: { vehicleId: { in: vIds }, status: { not: 'CANCELLED' }, assignedAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gte: pStart } }] }, include: { vehicle: true, driver: true }, orderBy: [{ assignedAt: 'asc' }] });
    const cols: Col[] = [
      { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'd', label: t('المندوب', 'Driver'), kind: 'text' }, { key: 'dc', label: t('رقم المندوب', 'Driver ID'), kind: 'text' },
      { key: 'st', label: t('الحالة', 'Status'), kind: 'text' }, { key: 'sh', label: t('الوردية', 'Shift'), kind: 'text' }, { key: 'a', label: t('الاستلام', 'Pickup'), kind: 'text' }, { key: 'e', label: t('التسليم', 'Return'), kind: 'text' },
      { key: 'ob', label: t('استلام نيابة', 'Pickup on behalf'), kind: 'text' }, { key: 'km', label: t('كم خلال العهدة', 'Km during custody'), kind: 'int' },
    ];
    const rows = list.map((c) => [c.vehicle.code, c.driver.name, c.driver.driverCode ?? '', lbl(CUSTODY_STATUS, c.status, locale), c.shiftLabel ?? '', c.startAt ? fmtTime(c.startAt, locale) : t('بانتظار الاستلام', 'Awaiting pickup'), c.endAt ? fmtTime(c.endAt, locale) : '—', c.pickupOnBehalf ? t('نعم', 'Yes') : '', c.returnOdometer != null && c.pickupOdometer != null ? c.returnOdometer - c.pickupOdometer : null]);
    return { ...base, columns: cols, rows, notes: [t('العهدة لا تنتهي إلا باعتماد التسليم من المسؤول.', 'Custody ends only when a manager approves the return.')] };
  }
  if (type === 'issues') {
    const list = await prisma.issue.findMany({ where: { companyId: cid, vehicleId: { in: vIds }, createdAt: { lt: pEnd }, OR: [{ stage: { kind: { in: ['OPEN', 'WORKING'] } } }, { updatedAt: { gte: pStart } }] }, include: { vehicle: true, stage: true, assignee: true, estimates: true, expenses: { where: { status: 'APPROVED' } } }, orderBy: { number: 'asc' } });
    const cols: Col[] = [
      { key: 'n', label: '#', kind: 'text' }, { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'ty', label: t('النوع', 'Type'), kind: 'text' }, { key: 'st', label: t('المرحلة', 'Stage'), kind: 'text' },
      { key: 'cv', label: t('الشمول', 'Coverage'), kind: 'text' }, { key: 'as', label: t('المسؤول', 'Assignee'), kind: 'text' }, { key: 'c', label: t('تاريخ البلاغ', 'Reported'), kind: 'text' }, { key: 'u', label: t('آخر تحديث', 'Updated'), kind: 'text' },
      ...(canCost ? [{ key: 'es', label: t('التقدير المعتمد', 'Approved estimate'), kind: 'sar' as const }, { key: 'ac', label: t('التكلفة المعتمدة', 'Approved cost'), kind: 'sar' as const }] : []),
    ];
    const rows = list.map((i) => [`#${i.number}`, i.vehicle.code, lbl(ISSUE_TYPE, i.type, locale), locale === 'ar' ? i.stage.nameAr : i.stage.nameEn, lbl(COVERAGE, i.coverage, locale), i.assignee?.name ?? '', fmtTime(i.createdAt, locale), fmtTime(i.updatedAt, locale),
      ...(canCost ? [i.estimates.filter((e) => e.status === 'APPROVED').reduce((s, e) => Math.max(s, e.amount), 0) || null, i.expenses.reduce((s, e) => s + e.total, 0) || null] : [])]);
    return { ...base, columns: cols, rows, notes: [t('الصيانة المشمولة بالعقد لا تضيف تكلفة.', 'Maintenance covered by the contract adds no cost.')] };
  }
  // downtime
  const list = await prisma.downtime.findMany({ where: { vehicleId: { in: vIds }, startAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gt: pStart } }] }, orderBy: { startAt: 'asc' } });
  const now = new Date();
  const cols: Col[] = [
    { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'r', label: t('السبب', 'Reason'), kind: 'text' }, { key: 's', label: t('البداية', 'Start'), kind: 'text' }, { key: 'e', label: t('النهاية', 'End'), kind: 'text' },
    { key: 'h', label: t('ساعات داخل الفترة', 'Hours within period'), kind: 'hours' },
  ];
  const rows = list.map((d) => [vMap.get(d.vehicleId)?.code ?? '', d.reason, fmtTime(d.startAt, locale), d.endAt ? fmtTime(d.endAt, locale) : t('مستمر', 'Ongoing'), Math.round(overlapMs(d.startAt, d.endAt ?? now, pStart, pEnd < now ? pEnd : now) / 3600_000)]);
  const total = rows.reduce((s, r) => s + (r[4] as number), 0);
  return { ...base, columns: cols, rows, totals: [t('الإجمالي', 'Total'), '', '', '', total], notes: [t('التوقف يُحسب داخل الفترة فقط، بلا تكرار بين الفترات المتداخلة.', 'Downtime is counted inside the period only, without double counting.'), t(`حتى ${dayOf(now)}`, `As of ${dayOf(now)}`)] };
}
