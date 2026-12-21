import { mkdir, writeFile, readFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { prisma } from '@/lib/db';
import { type Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';

// المسموح: صور وPDF فقط. لا SVG ولا HTML ولا ملفات تنفيذية.
const ALLOWED: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export const MAX_FILE = 8 * 1024 * 1024;
export const MAX_FILES = 6;
export type Entity = 'vehicle' | 'contract' | 'issue' | 'expense' | 'custody' | 'settlement';

export function storageDir() {
  return path.resolve(process.env.STORAGE_DIR || './storage');
}
function safeName(n: string) {
  const base = path.basename(String(n || 'file')).replace(/[^\p{L}\p{N}._ -]/gu, '_').slice(0, 80);
  return base || 'file';
}

/** يتحقق من المحتوى الفعلي للملف (لا يكتفي بالامتداد) */
export async function inspectFiles(files: File[]) {
  const list = files.filter((f) => f && typeof f === 'object' && f.size > 0);
  if (list.length > MAX_FILES) throw new DomainError(`الحد ${MAX_FILES} ملفات.`, `Max ${MAX_FILES} files.`);
  const out: { buf: Buffer; mime: string; ext: string; name: string }[] = [];
  for (const f of list) {
    if (f.size > MAX_FILE) throw new DomainError('حجم الملف أكبر من 8 ميجابايت.', 'File is larger than 8 MB.');
    const buf = Buffer.from(await f.arrayBuffer());
    const t = await fileTypeFromBuffer(buf);
    if (!t || !ALLOWED[t.mime]) throw new DomainError('نوع الملف غير مسموح. المسموح: JPG وPNG وWEBP وPDF.', 'File type not allowed. Allowed: JPG, PNG, WEBP, PDF.');
    out.push({ buf, mime: t.mime, ext: ALLOWED[t.mime], name: safeName(f.name) });
  }
  return out;
}

export async function storeFiles(ctx: Ctx, entity: Entity, entityId: number, files: Awaited<ReturnType<typeof inspectFiles>>) {
  if (!files.length) return [];
  const dir = storageDir();
  await mkdir(dir, { recursive: true });
  const ids: number[] = [];
  for (const f of files) {
    const key = `${randomUUID()}.${f.ext}`;
    await writeFile(path.join(dir, key), f.buf, { flag: 'wx' });
    const a = await prisma.attachment.create({ data: { companyId: ctx.user.companyId, entity, entityId, fileName: f.name, mime: f.mime, size: f.buf.length, storageKey: key, uploadedById: ctx.user.id } });
    ids.push(a.id);
  }
  return ids;
}

/** هل يملك المستخدم الوصول للكيان المرتبط بالمرفق؟ */
export async function canAccessEntity(ctx: Ctx, entity: string, entityId: number): Promise<boolean> {
  const cid = ctx.user.companyId;
  const p = ctx.perms;
  if (ctx.kind === 'DRIVER') {
    if (entity === 'issue') return !!(await prisma.issue.findFirst({ where: { id: entityId, companyId: cid, reporterId: ctx.user.id } }));
    if (entity === 'custody') return !!(await prisma.custody.findFirst({ where: { id: entityId, driverId: ctx.user.id } }));
    return false;
  }
  switch (entity) {
    case 'vehicle': return p.has('vehicles.view') && !!(await prisma.vehicle.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'contract': return p.has('contracts.view') && !!(await prisma.contract.findFirst({ where: { id: entityId, companyId: cid } }));
    case 'issue': return p.has('issues.view') && !!(await prisma.issue.findFirst({ where: { id: entityId, companyId: cid } }));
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
