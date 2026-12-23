import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { prisma, type Tx } from '@/lib/db';
import { type Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';

// المسموح: صور وPDF فقط. لا SVG ولا HTML ولا ملفات تنفيذية.
const ALLOWED: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const MAX_FILE = 8 * 1024 * 1024;
export const MAX_FILES = 6;
export type Entity = 'vehicle' | 'contract' | 'issue' | 'expense' | 'custody' | 'settlement' | 'accident' | 'document';
const DOC_MIMES = ['application/pdf', 'image/jpeg', 'image/png'];

export function storageDir() {
  return path.resolve(process.env.STORAGE_DIR || './storage');
}
function safeName(n: string) {
  const base = path.basename(String(n || 'file')).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 80);
  return base || 'file';
}

/** يتحقق من المحتوى الفعلي للملف (لا يكتفي بالامتداد) */
export async function inspectFiles(files: File[], opts: { documents?: boolean } = {}) {
  const list = files.filter((f) => f && typeof f === 'object' && f.size > 0);
  if (list.length > MAX_FILES) throw new DomainError(`الحد ${MAX_FILES} ملفات.`, `Max ${MAX_FILES} files.`);
  const out: { buf: Buffer; mime: string; ext: string; name: string }[] = [];
  for (const f of list) {
    if (f.size > MAX_FILE) throw new DomainError('حجم الملف أكبر من 8 ميجابايت.', 'File is larger than 8 MB.', 'FILE_TOO_LARGE');
    const buf = Buffer.from(await f.arrayBuffer());
    const t = await fileTypeFromBuffer(buf);
    if (opts.documents && (!t || !DOC_MIMES.includes(t.mime))) throw new DomainError('نوع الملف غير مسموح للوثائق. المسموح: PDF وJPEG وPNG.', 'File type not allowed for documents. Allowed: PDF, JPEG, PNG.', 'BAD_FILE');
    if (!t || !ALLOWED[t.mime]) throw new DomainError('نوع الملف غير مسموح. المسموح: JPG وPNG وWEBP وPDF.', 'File type not allowed. Allowed: JPG, PNG, WEBP, PDF.', 'BAD_FILE');
    out.push({ buf, mime: t.mime, ext: ALLOWED[t.mime], name: safeName(f.name) });
  }
  return out;
}

export type CheckedFile = Awaited<ReturnType<typeof inspectFiles>>[number];
/**
 * يكتب الملفات بأسماء عشوائية ثم يشغّل fn داخل معاملة واحدة تحفظ السجل ومرفقاته معًا.
 * إذا فشلت المعاملة تُحذف الملفات التي كُتبت للتو، فلا يبقى سجل بلا ملف ولا ملف بلا سجل.
 */
export async function withStoredFiles<T>(ctx: Ctx, entity: Entity, files: CheckedFile[], fn: (tx: Tx, attach: (entityId: number) => Promise<number | null>) => Promise<T>): Promise<T> {
  const dir = storageDir();
  if (files.length) await mkdir(dir, { recursive: true });
  const written: { key: string; f: CheckedFile }[] = [];
  try {
    for (const f of files) {
      const key = `${randomUUID()}.${f.ext}`;
      await writeFile(path.join(dir, key), f.buf, { flag: 'wx' });
      written.push({ key, f });
    }
    return await prisma.$transaction((tx) => fn(tx, async (entityId) => {
      if (!written.length) return null;
      const made = await tx.attachment.createManyAndReturn({ data: written.map(({ key, f }) => ({ companyId: ctx.user.companyId, entity, entityId, fileName: f.name, mime: f.mime, size: f.buf.length, storageKey: key, uploadedById: ctx.user.id })), select: { id: true } });
      const first = Math.min(...made.map((a) => a.id));
      // مستند المصروف والتسوية يُربط بالسجل نفسه، فتعرضه القوائم وصفحة الاعتماد
      if (entity === 'expense') await tx.expense.updateMany({ where: { id: entityId, docAttachmentId: null }, data: { docAttachmentId: first } });
      if (entity === 'settlement') await tx.settlement.updateMany({ where: { id: entityId, docAttachmentId: null }, data: { docAttachmentId: first } });
      return first;
    }));
  } catch (e) {
    await Promise.all(written.map(({ key }) => unlink(path.join(dir, key)).catch(() => {})));
    throw e;
  }
}

/** إضافة ملفات لسجل موجود */
export async function storeFiles(ctx: Ctx, entity: Entity, entityId: number, files: CheckedFile[]) {
  if (files.length) await withStoredFiles(ctx, entity, files, (_tx, attach) => attach(entityId));
}

/** هل يملك المستخدم الوصول للكيان المرتبط بالمرفق؟ */
export async function canAccessEntity(ctx: Ctx, entity: string, entityId: number): Promise<boolean> {
  const cid = ctx.user.companyId;
  const p = ctx.perms;
  if (ctx.kind === 'DRIVER') {
    if (entity === 'issue') return !!(await prisma.issue.findFirst({ where: { id: entityId, companyId: cid, reporterId: ctx.user.id } }));
    if (entity === 'custody') return !!(await prisma.custody.findFirst({ where: { id: entityId, driverId: ctx.user.id } }));
    if (entity === 'accident') return p.has('driver.accidents') && !!(await prisma.accident.findFirst({ where: { id: entityId, companyId: cid, reporterId: ctx.user.id } }));
    // وثائق السيارات لا تظهر للمندوب
    return false;
  }
  switch (entity) {
    case 'vehicle': return p.has('vehicles.view') && !!(await prisma.vehicle.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'contract': return p.has('contracts.view') && !!(await prisma.contract.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'issue': return p.has('issues.view') && !!(await prisma.issue.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'accident': return !!(await prisma.accident.findFirst({ where: { id: entityId, companyId: cid, ...(p.has('accidents.view') ? {} : { assigneeId: ctx.user.id }) } }));
    case 'document': return p.has('documents.view') && !!(await prisma.vehicleDocument.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'custody': return (p.has('custody.manage') || p.has('vehicles.view')) && !!(await prisma.custody.findFirst({ where: { id: entityId, vehicle: { companyId: cid } } }));
    case 'expense': return p.has('costs.view') && !!(await prisma.expense.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'settlement': return p.has('costs.view') && !!(await prisma.settlement.findFirst({ where: { id: entityId, companyId: cid } }));
  }
  return false;
}

export async function readAttachment(ctx: Ctx, id: number) {
  const a = await prisma.attachment.findFirst({ where: { id, companyId: ctx.user.companyId } });
  if (!a) throw new NotFoundError();
  if (!(await canAccessEntity(ctx, a.entity, a.entityId))) throw new ForbiddenError();
  const buf = await readFile(path.join(storageDir(), path.basename(a.storageKey)));
  return { a, buf };
}

export async function listAttachments(ctx: Ctx, entity: Entity, entityId: number) {
  if (!(await canAccessEntity(ctx, entity, entityId))) return [];
  return prisma.attachment.findMany({ where: { companyId: ctx.user.companyId, entity, entityId }, orderBy: { id: 'asc' } });
}

/** استجابة تنزيل المرفق: نفس الترويسات للجلسة (كوكي) ولواجهة API (Bearer) */
export async function attachmentResponse(ctx: Ctx, id: number) {
  const { a, buf } = await readAttachment(ctx, id);
  return new Response(new Uint8Array(buf), {
    headers: {
      'Content-Type': a.mime,
      'Content-Length': String(buf.length),
      'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.fileName)}`,
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
      'Cache-Control': 'private, no-store',
    },
  });
}
