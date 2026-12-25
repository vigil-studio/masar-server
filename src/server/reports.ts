import 'server-only';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import type { Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { dayStart, dayEndExclusive, overlapMs, dayOf } from '@/lib/time';
import { fmtDay, fmtTime, type Locale } from '@/lib/i18n';
import { computeCosts, sumCosts } from './costs';
import { accidentExpenses, accidentWhere, sumExpenses } from './accidents';
import { documentRows } from './documents';
import { ACCIDENT_STATUS, DOC_STATUS, DOC_TYPE, OWNERSHIP, PRICING, KM_SCOPE, CUSTODY_STATUS, ISSUE_TYPE, COVERAGE, lbl } from '@/lib/labels';

export const REPORT_TYPES = ['costs', 'contracts', 'custody', 'issues', 'accidents', 'documents', 'downtime'] as const;
export type ReportFilter = { vehicleIds?: number[]; status?: string; docType?: string };
export type ReportType = (typeof REPORT_TYPES)[number];
export type Col = { key: string; label: string; kind: 'text' | 'sar' | 'int' | 'hours' };
export type Cell = string | number | null;
export type Report = { type: ReportType; title: string; from: string; to: string; columns: Col[]; rows: Cell[][]; totals?: Cell[]; notes: string[]; asOf?: string };

export function reportTitle(type: ReportType, locale: Locale) {
  const m: Record<ReportType, [string, string]> = { costs: ['تقرير التكاليف', 'Costs report'], contracts: ['تقرير العقود', 'Contracts report'], custody: ['تقرير العهد', 'Custody report'], issues: ['تقرير الصيانة والبلاغات', 'Maintenance & issues report'], accidents: ['تقرير الحوادث', 'Accidents report'], documents: ['تقرير الوثائق', 'Documents report'], downtime: ['تقرير التوقف', 'Downtime report'] };
  return locale === 'ar' ? m[type][0] : m[type][1];
}
/** أقصى صفوف في تقرير واحد: ما فوقه يملأ ذاكرة الخادم عند البناء والتصدير، فيُطلب تضييق الفترة بدل أن يسقط الخادم */
export const REPORT_MAX_ROWS = 20000;
function capped<T>(list: T[]): T[] {
  if (list.length > REPORT_MAX_ROWS) throw new DomainError(`التقرير أكبر من ${REPORT_MAX_ROWS} صف. ضيّق الفترة أو اختر سيارات محددة.`, `The report has more than ${REPORT_MAX_ROWS} rows. Narrow the period or pick specific vehicles.`, 'TOO_MANY_ROWS');
  return list;
}

const KNOWN = new Set<string>(['costs', 'contracts', 'custody', 'issues', 'accidents', 'documents', 'downtime']);
export function canRunReport(ctx: Ctx, type: ReportType) {
  if (!ctx.perms.has('reports.view') || !KNOWN.has(type)) return false; // نوع غير معروف ليس تقريرًا
  if (type === 'costs' && !ctx.perms.has('costs.view')) return false;
  if (type === 'accidents' && !ctx.perms.has('accidents.view')) return false;
  if (type === 'documents' && !ctx.perms.has('documents.view')) return false;
  // التقرير لا يفتح قسمًا حُجب عن الدور: من لا يرى العقود أو البلاغات أو السيارات لا يصدّرها
  if (type === 'contracts' && !ctx.perms.has('contracts.view')) return false;
  if (type === 'issues' && !ctx.perms.has('issues.view')) return false;
  if ((type === 'custody' || type === 'downtime') && !ctx.perms.has('vehicles.view')) return false;
  return true;
}

/** يبني التقرير على الخادم بنفس المرشحات والصلاحيات، ويُستخدم للعرض والتصدير معًا */
export async function buildReport(ctx: Ctx, type: ReportType, from: string, to: string, locale: Locale, filter?: number[] | ReportFilter): Promise<Report> {
  const f: ReportFilter = Array.isArray(filter) ? { vehicleIds: filter } : filter ?? {};
  const vehicleIds = f.vehicleIds;
  if (!canRunReport(ctx, type)) throw new ForbiddenError();
  const t = (a: string, e: string) => (locale === 'ar' ? a : e);
  const cid = ctx.user.companyId;
  const canCost = ctx.perms.has('costs.view');
  const vWhere = { companyId: cid, ...(vehicleIds?.length ? { id: { in: vehicleIds } } : {}) };
  const vehicles = (await prisma.vehicle.findMany({ where: vWhere })).sort(byCode);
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
    const rows = list.map((c) => { const v = vMap.get(c.vehicleId)!; return [v.code, v.plate, lbl(OWNERSHIP, v.ownership, locale), c.rent, c.fuel, c.repair, c.other, c.settlements ? -c.settlements : 0, c.net, c.pending.amount, Math.round(c.downtimeMs / 3600_000), c.orders.matched, c.perOrder, st(c.orders.status) + (c.orders.through && c.perOrder != null ? t(` حتى ${fmtDay(c.orders.through, 'ar')}`, ` to ${fmtDay(c.orders.through, 'en')}`) : '')]; });
    const s = sumCosts(list);
    return { ...base, columns: cols, rows, totals: [t('الإجمالي', 'Total'), '', '', s.rent, s.fuel, s.repair, s.other, s.settlements ? -s.settlements : 0, s.net, s.pending, Math.round(s.downtimeMs / 3600_000), list.reduce((a, c) => a + c.orders.matched, 0), null, ''], notes: [
      t('المعتمد فقط يدخل التكلفة. المصاريف تُنسب لفترة الخدمة وتوزّع على أيامها.', 'Only approved items count. Expenses are attributed to their service period and spread over its days.'),
      ...(list.some((c) => c.orders.through) ? [t('الفترة لم تنتهِ: التكلفة لكل طلب محسوبة من التكلفة والطلبات حتى آخر يوم في تقارير الطلبات، وبقية الأعمدة للفترة كلها.', 'The period is still open: cost per order uses costs and orders up to the last reported day; the other columns cover the whole period.')] : []),
      ...((n) => (n ? [t(`صافي ${n} سيارة سالب: تسوياتها المعتمدة أكبر من مصاريفها المعتمدة في الفترة.`, `Net cost is negative for ${n} vehicle(s): approved settlements exceed approved expenses in this period.`)] : []))(list.filter((c) => c.net < 0).length),
      ...[...new Set(list.flatMap((c) => c.orders.notes.map((n) => (locale === 'ar' ? n.ar : n.en))))],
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
    const list = capped(await prisma.custody.findMany({ take: REPORT_MAX_ROWS + 1, where: { vehicleId: { in: vIds }, status: { not: 'CANCELLED' }, assignedAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gte: pStart } }] }, include: { vehicle: true, driver: true }, orderBy: [{ assignedAt: 'asc' }] }));
    const cols: Col[] = [
      { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'd', label: t('المندوب', 'Driver'), kind: 'text' }, { key: 'dc', label: t('رقم المندوب', 'Driver ID'), kind: 'text' },
      { key: 'st', label: t('الحالة', 'Status'), kind: 'text' }, { key: 'sh', label: t('الوردية', 'Shift'), kind: 'text' }, { key: 'a', label: t('الاستلام', 'Pickup'), kind: 'text' }, { key: 'e', label: t('التسليم', 'Return'), kind: 'text' },
      { key: 'ob', label: t('استلام نيابة', 'Pickup on behalf'), kind: 'text' }, { key: 'km', label: t('كم خلال العهدة', 'Km during custody'), kind: 'int' },
    ];
    const rows = list.map((c) => [c.vehicle.code, c.driver.name, c.driver.driverCode ?? '', lbl(CUSTODY_STATUS, c.status, locale), c.shiftLabel ?? '', c.startAt ? fmtTime(c.startAt, locale) : t('بانتظار الاستلام', 'Awaiting pickup'), c.endAt ? fmtTime(c.endAt, locale) : '—', c.pickupOnBehalf ? t('نعم', 'Yes') : '', c.returnOdometer != null && c.pickupOdometer != null ? c.returnOdometer - c.pickupOdometer : null]);
    return { ...base, columns: cols, rows, notes: [t('العهدة لا تنتهي إلا باعتماد التسليم من المسؤول.', 'Custody ends only when a manager approves the return.')] };
  }
  if (type === 'issues') {
    const list = capped(await prisma.issue.findMany({ take: REPORT_MAX_ROWS + 1, where: { companyId: cid, type: { not: 'ACCIDENT' }, vehicleId: { in: vIds }, createdAt: { lt: pEnd }, OR: [{ stage: { kind: { in: ['OPEN', 'WORKING'] } } }, { updatedAt: { gte: pStart } }] }, include: { vehicle: true, stage: true, assignee: true, accident: { select: { number: true } }, estimates: true, expenses: { where: { status: 'APPROVED' } } }, orderBy: { number: 'asc' } }));
    const cols: Col[] = [
      { key: 'n', label: '#', kind: 'text' }, { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'ty', label: t('النوع', 'Type'), kind: 'text' }, { key: 'st', label: t('المرحلة', 'Stage'), kind: 'text' },
      { key: 'cv', label: t('الشمول', 'Coverage'), kind: 'text' }, { key: 'ac0', label: t('ناتج عن حادث', 'From accident'), kind: 'text' }, { key: 'as', label: t('المسؤول', 'Assignee'), kind: 'text' }, { key: 'c', label: t('تاريخ البلاغ', 'Reported'), kind: 'text' }, { key: 'u', label: t('آخر تحديث', 'Updated'), kind: 'text' },
      ...(canCost ? [{ key: 'es', label: t('التقدير المعتمد', 'Approved estimate'), kind: 'sar' as const }, { key: 'ac', label: t('التكلفة المعتمدة', 'Approved cost'), kind: 'sar' as const }] : []),
    ];
    const rows = list.map((i) => [`#${i.number}`, i.vehicle.code, lbl(ISSUE_TYPE, i.type, locale), locale === 'ar' ? i.stage.nameAr : i.stage.nameEn, lbl(COVERAGE, i.coverage, locale), i.accident ? `#${i.accident.number}` : '', i.assignee?.name ?? '', fmtTime(i.createdAt, locale), fmtTime(i.updatedAt, locale),
      ...(canCost ? [i.estimates.filter((e) => e.status === 'APPROVED').reduce((s, e) => Math.max(s, e.amount), 0) || null, i.expenses.reduce((s, e) => s + e.total, 0) || null] : [])]);
    return { ...base, columns: cols, rows, notes: [t('الصيانة المشمولة بالعقد لا تضيف تكلفة.', 'Maintenance covered by the contract adds no cost.'), t('الحوادث لها تقرير مستقل ولا تظهر هنا. بلاغ الإصلاح الناتج عن حادث يحمل رقمه.', 'Accidents have their own report and are not listed here. A repair that came from an accident carries its number.')] };
  }
  if (type === 'accidents') {
    const list = capped(await prisma.accident.findMany({ take: REPORT_MAX_ROWS + 1, where: accidentWhere(ctx, { status: f.status, from, to }), include: { vehicle: true, driver: true, assignee: true, issues: { select: { number: true } } }, orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }] }));
    const mine = vehicleIds?.length ? list.filter((a) => vehicleIds.includes(a.vehicleId)) : list;
    const files = new Map((await prisma.attachment.groupBy({ by: ['entityId'], where: { companyId: cid, entity: 'accident' }, _count: true })).map((g) => [g.entityId, g._count]));
    const sums = new Map<number, { approved: number; pending: number }>();
    if (canCost) {
      const by = new Map<number, { status: string; total: number }[]>();
      for (let k = 0; k < mine.length; k += 400) for (const e of await accidentExpenses(cid, mine.slice(k, k + 400).map((a) => a.id))) by.set(e.forAccident, [...(by.get(e.forAccident) ?? []), e]);
      for (const [id, rows] of by) sums.set(id, sumExpenses(rows));
    }
    const old = await prisma.issue.count({ where: { companyId: cid, type: 'ACCIDENT', accidentId: null } });
    const cols: Col[] = [
      { key: 'n', label: '#', kind: 'text' }, { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'd', label: t('المندوب وقت الحادث', 'Driver at the time'), kind: 'text' }, { key: 'at', label: t('وقت الحادث', 'Accident time'), kind: 'text' },
      { key: 'p', label: t('المكان', 'Place'), kind: 'text' }, { key: 'st', label: t('الحالة', 'Status'), kind: 'text' }, { key: 'as', label: t('مسؤول المتابعة', 'Follow-up by'), kind: 'text' }, { key: 'x', label: t('المرجع الخارجي', 'External ref.'), kind: 'text' },
      { key: 'i', label: t('بلاغ الإصلاح', 'Repair issue'), kind: 'text' }, { key: 'f', label: t('المرفقات', 'Files'), kind: 'int' }, { key: 'cr', label: t('سبب الإغلاق', 'Closing reason'), kind: 'text' },
      ...(canCost ? [{ key: 'ca', label: t('التكلفة المعتمدة', 'Approved cost'), kind: 'sar' as const }, { key: 'cp', label: t('بانتظار الاعتماد (غير محسوب)', 'Pending (not counted)'), kind: 'sar' as const }] : []),
    ];
    const rows: Cell[][] = mine.map((a) => [`#${a.number}`, a.vehicle.code, a.driver?.name ?? t('لا عهدة موثقة', 'No documented custody'), fmtTime(a.occurredAt, locale), a.place, lbl(ACCIDENT_STATUS, a.status, locale), a.assignee?.name ?? '', [a.externalBy, a.externalRef].filter(Boolean).join(' '), a.issues.map((i) => `#${i.number}`).join('، '), files.get(a.id) ?? 0, a.closeReason ?? '', ...(canCost ? [sums.get(a.id)?.approved ?? 0, sums.get(a.id)?.pending ?? 0] : [])]);
    const total = [...sums.values()].reduce((s, x) => ({ approved: s.approved + x.approved, pending: s.pending + x.pending }), { approved: 0, pending: 0 });
    return { ...base, columns: cols, rows, ...(canCost ? { totals: [t('الإجمالي', 'Total'), ...Array(10).fill(''), total.approved, total.pending] } : {}), notes: [
      t('تكلفة الحادث تشمل مصاريفه المباشرة ومصاريف بلاغ إصلاحه، وكل مصروف يُحسب مرة واحدة وبعد اعتماد المالك فقط. وهي جزء من تقرير التكاليف وليست إضافة عليه.', 'Accident cost covers its direct expenses and its repair issue expenses; each expense counts once and only after owner approval. It is part of the costs report, not on top of it.'),
      t('المرجع الخارجي مُدخل يدويًا، ولا يوجد ربط مع أي جهة رسمية.', 'External references are typed in manually; there is no link to any official body.'),
      ...(old ? [t(`يوجد ${old} بلاغ قديم من نوع «حادث» لم يُسجّل بعد في قسم الحوادث.`, `${old} older issue(s) of type “Accident” are not yet recorded in the Accidents section.`)] : []),
    ] };
  }
  if (type === 'documents') {
    const list = await documentRows(ctx, { vehicleIds, type: f.docType, status: f.status });
    const cols: Col[] = [
      { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'pl', label: t('اللوحة', 'Plate'), kind: 'text' }, { key: 'ty', label: t('الوثيقة', 'Document'), kind: 'text' }, { key: 'st', label: t('الحالة', 'Status'), kind: 'text' },
      { key: 'e', label: t('الانتهاء (ميلادي مستخدم في الحساب)', 'Expiry (Gregorian, used in calculation)'), kind: 'text' }, { key: 'ei', label: t('كما أُدخل', 'As entered'), kind: 'text' }, { key: 'l', label: t('الأيام المتبقية', 'Days left'), kind: 'int' },
      { key: 'n', label: t('رقم الوثيقة', 'Number'), kind: 'text' }, { key: 'is', label: t('الجهة', 'Issuer'), kind: 'text' }, { key: 'u', label: t('تاريخ الرفع', 'Uploaded'), kind: 'text' },
    ];
    const rows: Cell[][] = list.map((d) => [d.code, d.plate, lbl(DOC_TYPE, d.type, locale), lbl(DOC_STATUS, d.status, locale), d.expiryDate ?? '', d.expiryInput ? `${d.expiryInput} ${d.expiryCalendar === 'HIJRI' ? t('هـ', 'H') : t('م', 'G')}` : '', d.daysLeft, d.number ?? '', d.issuer ?? '', d.uploadedAt ? fmtDay(dayOf(d.uploadedAt), locale) : '']);
    const today = dayOf(new Date());
    return { ...base, asOf: today, columns: cols, rows, notes: [
      t('الحالة محسوبة من التاريخ المسجّل في المنصة، وليست تحققًا رسميًا من الجهة المصدرة.', 'Status is computed from the date recorded in the platform; it is not an official verification.'),
      t('رفع نسخة جديدة هنا لا يجدد الوثيقة لدى الجهة.', 'Uploading a new copy here does not renew the document with the issuer.'),
    ] };
  }
  // downtime
  const list = capped(await prisma.downtime.findMany({ take: REPORT_MAX_ROWS + 1, where: { vehicleId: { in: vIds }, startAt: { lt: pEnd }, OR: [{ endAt: null }, { endAt: { gt: pStart } }] }, orderBy: { startAt: 'asc' } }));
  const now = new Date();
  const cols: Col[] = [
    { key: 'v', label: t('السيارة', 'Vehicle'), kind: 'text' }, { key: 'r', label: t('السبب', 'Reason'), kind: 'text' }, { key: 's', label: t('البداية', 'Start'), kind: 'text' }, { key: 'e', label: t('النهاية', 'End'), kind: 'text' },
    { key: 'h', label: t('ساعات داخل الفترة', 'Hours within period'), kind: 'hours' },
  ];
  const rows = list.map((d) => [vMap.get(d.vehicleId)?.code ?? '', d.reason, fmtTime(d.startAt, locale), d.endAt ? fmtTime(d.endAt, locale) : t('مستمر', 'Ongoing'), Math.round(overlapMs(d.startAt, d.endAt ?? now, pStart, pEnd < now ? pEnd : now) / 3600_000)]);
  const total = rows.reduce((s, r) => s + (r[4] as number), 0);
  return { ...base, columns: cols, rows, totals: [t('الإجمالي', 'Total'), '', '', '', total], notes: [t('التوقف يُحسب داخل الفترة فقط، بلا تكرار بين الفترات المتداخلة.', 'Downtime is counted inside the period only, without double counting.'), t(`حتى ${dayOf(now)}`, `As of ${dayOf(now)}`)] };
}
