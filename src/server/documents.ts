import { Prisma } from '@prisma/client';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { parseCalendarDate } from '@/lib/hijri';
import { SETTING_DEFAULTS } from '@/lib/settings';
import { addDays, daysInclusive, todayRiyadh } from '@/lib/time';
import { withStoredFiles, type CheckedFile } from './files';

/**
 * وثائق السيارات. الحالة محسوبة من التاريخ الذي سجّله المستخدم فقط، وليست تحققًا رسميًا من الجهة المصدرة.
 * رفع نسخة جديدة لا يعني تجديد الوثيقة لدى الجهة.
 */
export const DOC_TYPES = ['OPERATION_CARD', 'INSURANCE', 'PERIODIC_INSPECTION', 'VEHICLE_LICENSE'] as const;
export type DocType = (typeof DOC_TYPES)[number];
export const DOC_STATUSES = ['EXPIRED', 'EXPIRING', 'MISSING', 'NO_EXPIRY', 'VALID'] as const;
export type DocStatus = (typeof DOC_STATUSES)[number];
export type AlertDays = Record<DocType, number>;

/** يوم الانتهاء نفسه ما زال ضمن الصلاحية (0 يوم متبقٍ)، واليوم التالي منتهية */
export function documentStatus(expiryDate: string | null, today: string, alertDays: number): { status: Exclude<DocStatus, 'MISSING'>; daysLeft: number | null } {
  if (!expiryDate) return { status: 'NO_EXPIRY', daysLeft: null };
  const daysLeft = daysInclusive(today, expiryDate) - 1;
  return { status: daysLeft < 0 ? 'EXPIRED' : daysLeft <= alertDays ? 'EXPIRING' : 'VALID', daysLeft };
}

export async function getAlertDays(companyId: number): Promise<AlertDays> {
  const rows = await prisma.setting.findMany({ where: { companyId, key: { startsWith: 'documents.alertDays.' } } });
  return Object.fromEntries(DOC_TYPES.map((t) => {
    const key = `documents.alertDays.${t}` as const;
    const n = Number(rows.find((r) => r.key === key)?.value);
    return [t, Number.isInteger(n) && n > 0 ? n : SETTING_DEFAULTS[key]];
  })) as AlertDays;
}

export type DocumentInput = { vehicleId: number; type: string; number?: string; issuer?: string; issueDate?: string; issueCalendar?: string; expiryDate?: string; expiryCalendar?: string; notes?: string };
const text = (v: unknown, max: number) => String(v ?? '').trim().slice(0, max) || null;

/** المطلوب فقط: السيارة والنوع والملف. الرقم والجهة والتواريخ عند توفرها. */
export async function uploadDocument(ctx: Ctx, i: DocumentInput, files: CheckedFile[]) {
  requirePerm(ctx, 'documents.manage');
  const cid = ctx.user.companyId;
  const v = await prisma.vehicle.findFirst({ where: { id: i.vehicleId, companyId: cid } });
  if (!v) throw new DomainError('اختر السيارة.', 'Choose the vehicle.');
  if (!DOC_TYPES.includes(i.type as DocType)) throw new DomainError('اختر نوع الوثيقة.', 'Choose the document type.');
  if (!files.length) throw new DomainError('أرفق ملف الوثيقة.', 'Attach the document file.', 'NO_FILE');
  const issue = parseCalendarDate(i.issueDate, i.issueCalendar), expiry = parseCalendarDate(i.expiryDate, i.expiryCalendar);
  if (issue === 'INVALID') throw new DomainError('تاريخ الإصدار غير صحيح للتقويم المختار (مثال: 1448-05-20 هجري أو 2026-11-01 ميلادي).', 'Invalid issue date for the chosen calendar (e.g. 1448-05-20 Hijri or 2026-11-01 Gregorian).', 'BAD_DATE');
  if (expiry === 'INVALID') throw new DomainError('تاريخ الانتهاء غير صحيح للتقويم المختار (مثال: 1448-05-20 هجري أو 2026-11-01 ميلادي).', 'Invalid expiry date for the chosen calendar (e.g. 1448-05-20 Hijri or 2026-11-01 Gregorian).', 'BAD_DATE');
  if (issue && expiry && expiry.day < issue.day) throw new DomainError('تاريخ الانتهاء قبل تاريخ الإصدار.', 'Expiry date is before the issue date.', 'BAD_DATE');
  try {
    return await withStoredFiles(ctx, 'document', files, async (tx, attach) => {
      const prev = await tx.vehicleDocument.findFirst({ where: { vehicleId: v.id, type: i.type }, orderBy: { version: 'desc' } });
      if (prev?.isCurrent) {
        const r = await tx.vehicleDocument.updateMany({ where: { id: prev.id, isCurrent: true }, data: { isCurrent: false, replacedAt: new Date(), replacedById: ctx.user.id } });
        if (r.count !== 1) throw new DomainError('رُفعت نسخة أخرى للتو. حدّث الصفحة.', 'Another version was just uploaded. Refresh.', 'CONFLICT');
      }
      const d = await tx.vehicleDocument.create({
        data: {
          companyId: cid, vehicleId: v.id, type: i.type, version: (prev?.version ?? 0) + 1, number: text(i.number, 80), issuer: text(i.issuer, 120), notes: text(i.notes, 1000), uploadedById: ctx.user.id,
          issueCalendar: issue?.calendar, issueInput: issue?.input, issueDate: issue?.day, expiryCalendar: expiry?.calendar, expiryInput: expiry?.input, expiryDate: expiry?.day,
        },
      });
      await attach(d.id);
      // السجل يحفظ النوع والنسخة والتاريخ فقط، دون رقم الوثيقة ولا محتواها
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: prev ? 'document.replace' : 'document.upload', entity: 'document', entityId: d.id, before: prev ? { version: prev.version, expiryDate: prev.expiryDate } : undefined, after: { vehicle: v.code, type: d.type, version: d.version, expiryDate: d.expiryDate, files: files.length } });
      return d;
    });
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') throw new DomainError('رُفعت نسخة أخرى للتو. حدّث الصفحة.', 'Another version was just uploaded. Refresh.', 'CONFLICT');
    throw e;
  }
}

/** وثائق سيارة واحدة: السارية لكل نوع + كل النسخ السابقة + المرفقات */
export async function vehicleDocuments(ctx: Ctx, vehicleId: number, today = todayRiyadh()) {
  requirePerm(ctx, 'documents.view');
  const v = await prisma.vehicle.findFirst({ where: { id: vehicleId, companyId: ctx.user.companyId } });
  if (!v) throw new NotFoundError();
  const [docs, alert] = await Promise.all([prisma.vehicleDocument.findMany({ where: { vehicleId, companyId: ctx.user.companyId }, orderBy: { version: 'desc' } }), getAlertDays(ctx.user.companyId)]);
  const [files, users] = await Promise.all([
    prisma.attachment.findMany({ where: { companyId: ctx.user.companyId, entity: 'document', entityId: { in: docs.map((d) => d.id) } }, orderBy: { id: 'asc' }, select: { id: true, entityId: true, fileName: true, mime: true, size: true } }),
    prisma.user.findMany({ where: { id: { in: [...new Set(docs.map((d) => d.uploadedById))] } }, select: { id: true, name: true } }),
  ]);
  const names = new Map(users.map((u) => [u.id, u.name]));
  const full = docs.map((d) => ({ ...d, ...documentStatus(d.expiryDate, today, alert[d.type as DocType] ?? 30), uploader: names.get(d.uploadedById) ?? '—', files: files.filter((f) => f.entityId === d.id) }));
  return DOC_TYPES.map((type) => ({ type, current: full.find((d) => d.type === type && d.isCurrent) ?? null, history: full.filter((d) => d.type === type && !d.isCurrent) }));
}

export type DocRow = { key: string; vehicleId: number; code: string; plate: string; type: DocType; status: DocStatus; daysLeft: number | null; docId: number | null; number: string | null; issuer: string | null; expiryDate: string | null; expiryCalendar: string | null; expiryInput: string | null; version: number | null; uploadedAt: Date | null };
export type DocFilter = { q?: string; vehicleId?: number; vehicleIds?: number[]; type?: string; status?: string; from?: string; to?: string };

/** صف لكل (سيارة × نوع)، ومنها غير المرفوعة. الاستعلام خفيف (بلا مرفقات) والترتيب: الأعجل أولًا. */
export async function documentRows(ctx: Ctx, f: DocFilter = {}, today = todayRiyadh()): Promise<DocRow[]> {
  requirePerm(ctx, 'documents.view');
  return rowsFor(ctx.user.companyId, f, today);
}
async function rowsFor(cid: number, f: DocFilter, today: string): Promise<DocRow[]> {
  const q = f.q?.trim().slice(0, 60);
  const ids = f.vehicleIds?.length ? { in: f.vehicleIds } : f.vehicleId || undefined;
  const types = DOC_TYPES.filter((t) => !f.type || t === f.type);
  const [vs, docs, alert] = await Promise.all([
    prisma.vehicle.findMany({ where: { companyId: cid, archived: false, id: ids, ...(q ? { OR: [{ code: { contains: q } }, { plate: { contains: q } }] } : {}) }, select: { id: true, code: true, plate: true } }),
    prisma.vehicleDocument.findMany({ where: { companyId: cid, isCurrent: true, vehicleId: ids, type: { in: types } } }),
    getAlertDays(cid),
  ]);
  const map = new Map(docs.map((d) => [`${d.vehicleId}:${d.type}`, d]));
  const out: DocRow[] = [];
  for (const v of vs) for (const type of types) {
    const d = map.get(`${v.id}:${type}`);
    const s = d ? documentStatus(d.expiryDate, today, alert[type]) : { status: 'MISSING' as const, daysLeft: null };
    if (f.status && s.status !== f.status) continue;
    // الفترة = تاريخ الانتهاء داخلها. الوثيقة بلا تاريخ انتهاء لا تدخل مرشح الفترة.
    if ((f.from || f.to) && (!d?.expiryDate || (f.from && d.expiryDate < f.from) || (f.to && d.expiryDate > f.to))) continue;
    out.push({ key: `${v.id}-${type}`, vehicleId: v.id, code: v.code, plate: v.plate, type, ...s, docId: d?.id ?? null, number: d?.number ?? null, issuer: d?.issuer ?? null, expiryDate: d?.expiryDate ?? null, expiryCalendar: d?.expiryCalendar ?? null, expiryInput: d?.expiryInput ?? null, version: d?.version ?? null, uploadedAt: d?.createdAt ?? null });
  }
  const rank: Record<DocStatus, number> = { EXPIRED: 0, EXPIRING: 1, MISSING: 2, NO_EXPIRY: 3, VALID: 4 };
  const num = new Intl.Collator('en', { numeric: true });
  return out.sort((a, b) => rank[a.status] - rank[b.status] || (a.daysLeft ?? 0) - (b.daysLeft ?? 0) || num.compare(a.code, b.code));
}

/** أعداد سريعة للتنبيه في الرئيسية والقائمة: استعلامات عدّ فقط */
export async function documentCounts(companyId: number, today = todayRiyadh()): Promise<Record<DocStatus, number>> {
  const alert = await getAlertDays(companyId);
  const base = { companyId, isCurrent: true, vehicle: { archived: false } };
  const [vehicles, total, expired, none, ...soon] = await Promise.all([
    prisma.vehicle.count({ where: { companyId, archived: false } }),
    prisma.vehicleDocument.count({ where: base }),
    prisma.vehicleDocument.count({ where: { ...base, expiryDate: { lt: today } } }),
    prisma.vehicleDocument.count({ where: { ...base, expiryDate: null } }),
    ...DOC_TYPES.map((type) => prisma.vehicleDocument.count({ where: { ...base, type, expiryDate: { gte: today, lte: addDays(today, alert[type]) } } })),
  ]);
  const expiring = soon.reduce((a, b) => a + b, 0);
  return { EXPIRED: expired, EXPIRING: expiring, NO_EXPIRY: none, MISSING: vehicles * DOC_TYPES.length - total, VALID: total - expired - expiring - none };
}
