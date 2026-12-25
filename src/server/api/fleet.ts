import 'server-only';
import { requirePerm, type Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError } from '@/lib/errors';
import { isDay, riyadhLocalToDate } from '@/lib/time';
import { paging } from '@/lib/paging';
import { ACCIDENT_STATUSES, accidentEvents, accidentExpenses, changeAccidentStatus, countAccidents, createAccident, getAccidentForCtx, listAccidents, sumExpenses } from '@/server/accidents';
import { DOC_STATUSES, documentRows, uploadDocument, vehicleDocuments } from '@/server/documents';
import { inspectFiles, listAttachments } from '@/server/files';
import { integrationOverview } from '@/server/integrations/runner';
import { fields } from './http';

/** الحوادث والوثائق والربط للواجهة المنفصلة. كل فحص صلاحية داخل دوال الخدمة نفسها. */
const day = (u: URL, k: string) => { const v = u.searchParams.get(k); if (v && !isDay(v)) throw new DomainError('تاريخ غير صحيح.', 'Invalid date.', 'BAD_DATE'); return v ?? undefined; };
const num = (v: string | null) => { const n = Number(v); return Number.isInteger(n) && n > 0 && n <= 2147483647 ? n : undefined; };
/** رقم سجل من حقل نموذج: غير الصحيح يصير -1 فيرجع «غير موجود» بدل خطأ خادم */
const idOf = (v: string) => num(v) ?? -1;
const pageOf = (u: URL, total: number, size: number) => paging({ page: u.searchParams.get('page') ?? '1' }, total, Math.min(100, num(u.searchParams.get('size')) ?? size));
const wrap = <T,>(p: ReturnType<typeof paging>, items: T[]) => ({ items, page: p.page, pages: p.pages, total: p.total });

export async function accidents(ctx: Ctx, u: URL) {
  const f = { q: u.searchParams.get('q') ?? undefined, vehicleId: num(u.searchParams.get('vehicle')), status: u.searchParams.get('status') ?? undefined, from: day(u, 'from'), to: day(u, 'to') };
  const p = pageOf(u, await countAccidents(ctx, f), 50);
  const list = await listAccidents(ctx, f, p);
  const costs = ctx.perms.has('costs.view') ? await accidentExpenses(ctx.user.companyId, list.map((a) => a.id)) : null;
  const counts = Object.fromEntries(await Promise.all(ACCIDENT_STATUSES.map(async (status) => [status, await countAccidents(ctx, { ...f, status })])));
  return { counts, ...wrap(p, list.map((a) => ({
    id: a.id, number: a.number, status: a.status, occurredAt: a.occurredAt.toISOString(), place: a.place, unusable: a.unusable, vehicle: a.vehicle, driver: a.driver?.name ?? null, assignee: ctx.kind === 'DRIVER' ? null : a.assignee?.name ?? null, issues: a._count.issues,
    cost: costs ? sumExpenses(costs.filter((e) => e.forAccident === a.id)) : null,
  }))) };
}

export async function accident(ctx: Ctx, id: number) {
  const a = await getAccidentForCtx(ctx, id);
  const rows = ctx.perms.has('costs.view') ? await accidentExpenses(ctx.user.companyId, [id]) : null;
  const staff = ctx.kind !== 'DRIVER';
  return {
    id: a.id, number: a.number, status: a.status, occurredAt: a.occurredAt.toISOString(), createdAt: a.createdAt.toISOString(), place: a.place, description: a.description, unusable: a.unusable, externalRef: a.externalRef, externalBy: a.externalBy, closeReason: staff ? a.closeReason : null,
    vehicle: { id: a.vehicle.id, code: a.vehicle.code, plate: a.vehicle.plate }, driver: a.driver?.name ?? null, reporter: a.reporter.name, assignee: staff ? a.assignee?.name ?? null : null,
    issues: staff ? a.issues.map((i) => ({ id: i.id, number: i.number, stage: { ar: i.stage.nameAr, en: i.stage.nameEn, kind: i.stage.kind } })) : [],
    events: await accidentEvents(ctx, a),
    files: (await listAttachments(ctx, 'accident', id)).map((f) => ({ id: f.id, name: f.fileName, mime: f.mime, size: f.size })),
    expenses: rows?.map((e) => ({ id: e.id, description: e.description, category: { ar: e.category.nameAr, en: e.category.nameEn }, status: e.status, total: e.total, issue: e.issue?.number ?? null })) ?? null,
    cost: rows ? sumExpenses(rows) : null,
  };
}

export async function newAccident(ctx: Ctx, req: Request) {
  if (!ctx.perms.has(ctx.kind === 'DRIVER' ? 'driver.accidents' : 'accidents.manage')) throw new ForbiddenError(); // قبل قراءة الملفات
  const f = await fields(req);
  const files = await inspectFiles(f.files);
  const v = f.get('vehicleId');
  const a = await createAccident(ctx, { vehicleId: v ? idOf(v) : null, occurredAt: riyadhLocalToDate(f.get('occurredAt')), place: f.get('place'), description: f.get('description'), unusable: ['true', 'on', '1'].includes(f.get('unusable')), externalRef: f.get('externalRef'), externalBy: f.get('externalBy'), clientKey: f.get('clientKey') || null }, files);
  return { id: a.id, number: a.number, status: a.status };
}
export async function accidentStatus(ctx: Ctx, id: number, req: Request) {
  const f = await fields(req);
  await changeAccidentStatus(ctx, id, f.get('status'), f.get('note'));
  return { id, status: (await getAccidentForCtx(ctx, id)).status };
}

export async function documents(ctx: Ctx, u: URL) {
  const rows = await documentRows(ctx, { q: u.searchParams.get('q') ?? undefined, vehicleId: num(u.searchParams.get('vehicle')), type: u.searchParams.get('type') || undefined, from: day(u, 'from'), to: day(u, 'to') });
  const status = u.searchParams.get('status'), shown = status ? rows.filter((r) => r.status === status) : rows;
  const counts = Object.fromEntries(DOC_STATUSES.map((s) => [s, rows.filter((r) => r.status === s).length]));
  const p = pageOf(u, shown.length, 50);
  return { ...wrap(p, shown.slice(p.skip, p.skip + p.take)), counts }; // الأعداد بعد المرشحات الأخرى وقبل مرشح الحالة
}
export async function documentsOf(ctx: Ctx, vehicleId: number) {
  const one = (d: NonNullable<Awaited<ReturnType<typeof vehicleDocuments>>[number]['current']>) => ({
    id: d.id, version: d.version, status: d.status, daysLeft: d.daysLeft, number: d.number, issuer: d.issuer, notes: d.notes, issueDate: d.issueDate, issueCalendar: d.issueCalendar, issueInput: d.issueInput, expiryDate: d.expiryDate, expiryCalendar: d.expiryCalendar, expiryInput: d.expiryInput,
    uploader: d.uploader, uploadedAt: d.createdAt.toISOString(), files: d.files.map((f) => ({ id: f.id, name: f.fileName, mime: f.mime, size: f.size })),
  });
  return { types: (await vehicleDocuments(ctx, vehicleId)).map((t) => ({ type: t.type, current: t.current ? one(t.current) : null, history: t.history.map(one) })) };
}
export async function newDocument(ctx: Ctx, req: Request) {
  requirePerm(ctx, 'documents.manage'); // قبل قراءة الملفات
  const f = await fields(req);
  const files = await inspectFiles(f.files, { documents: true });
  const d = await uploadDocument(ctx, { vehicleId: idOf(f.get('vehicleId')), type: f.get('type'), number: f.get('number'), issuer: f.get('issuer'), issueDate: f.get('issueDate'), issueCalendar: f.get('issueCalendar'), expiryDate: f.get('expiryDate'), expiryCalendar: f.get('expiryCalendar'), notes: f.get('notes') }, files);
  return { id: d.id, vehicleId: d.vehicleId, type: d.type, version: d.version, expiryDate: d.expiryDate };
}
export const integrations = (ctx: Ctx) => integrationOverview(ctx);
