import { mkdir, writeFile, readFile, unlink } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { fileTypeFromBuffer } from 'file-type';
import { prisma, type Tx } from '@/lib/db';
import { type Ctx } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { audit } from '@/lib/audit';
import { MAX_FILE, MAX_FILES, MAX_TOTAL } from '@/lib/limits';

// المسموح: صور وPDF فقط. لا SVG ولا HTML ولا ملفات تنفيذية.
const ALLOWED: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'application/pdf': 'pdf' };
export { MAX_FILE, MAX_FILES };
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
  if (list.reduce((n, f) => n + f.size, 0) > MAX_TOTAL) throw new DomainError(`مجموع الملفات أكبر من ${MAX_TOTAL / 1024 / 1024} ميجابايت. ارفعها على مرتين.`, `The files total more than ${MAX_TOTAL / 1024 / 1024} MB. Upload them in two goes.`, 'FILE_TOO_LARGE');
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

/** إعادة إرسال بالمفتاح نفسه: هل الملفات هي التي حُفظت؟ */
export async function sameFiles(companyId: number, entity: Entity, entityId: number, files: CheckedFile[]) {
  if (!files.length) return true;
  const kept = await prisma.attachment.findMany({ where: { companyId, entity, entityId }, select: { size: true } });
  const left = kept.map((k) => k.size);
  return files.every((f) => { const at = left.indexOf(f.buf.length); if (at < 0) return false; left.splice(at, 1); return true; });
}
/** وصل الأول ثم عُدّل النموذج وأُرسل: لا نقول «تم» ونسقط التعديل */
export const alreadySaved = (number: number, what: 'issue' | 'accident') => (what === 'issue'
  ? new DomainError(`وصل بلاغك رقم ${number} من الإرسال السابق، والتعديل الأخير لم يُحفظ. افتح البلاغ وأضف ما تغيّر.`, `Your issue #${number} was saved by the earlier send; the latest changes were not. Open it and add what changed.`, 'ALREADY_SAVED')
  : new DomainError(`وصل الحادث رقم ${number} من الإرسال السابق، والتعديل الأخير لم يُحفظ. افتح الحادث وأضف ما تغيّر.`, `Accident #${number} was saved by the earlier send; the latest changes were not. Open it and add what changed.`, 'ALREADY_SAVED'));

/** إضافة ملفات لسجل موجود، مع سطر في سجل التدقيق: من أضاف ماذا ومتى */
export async function storeFiles(ctx: Ctx, entity: Entity, entityId: number, files: CheckedFile[]) {
  if (!files.length) return;
  await withStoredFiles(ctx, entity, files, async (tx, attach) => {
    await assertNotDecided(ctx, entity, entityId, tx); // قرار صدر بين الفحص والحفظ
    await attach(entityId);
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'attachment.add', entity, entityId, after: { files: files.map((f) => f.name) } });
  });
}

/**
 * هل يحق لهذا المستخدم إضافة مرفق لهذا السجل الآن؟ الفحص هنا في الخادم؛ إخفاء النموذج في الصفحة ليس حماية.
 * المندوب: سجله هو، بصلاحيته، وما زال مفتوحًا. الموظف: صلاحية إدارة القسم (ويضيف فاتورة الورشة أو تقريرها بعد إغلاق البلاغ)، والسجل المالي المبتوت فيه للمالك فقط.
 */
export async function assertCanAttach(ctx: Ctx, entity: Entity, entityId: number) {
  if (!(await canAccessEntity(ctx, entity, entityId))) throw new ForbiddenError();
  const shut = (ar: string, en: string) => new DomainError(ar, en, 'CLOSED');
  if (ctx.kind === 'DRIVER') {
    if (entity === 'issue') {
      if (!ctx.perms.has('driver.issues')) throw new ForbiddenError();
      const i = await prisma.issue.findUniqueOrThrow({ where: { id: entityId }, select: { stage: { select: { kind: true } } } });
      if (['CLOSED', 'CANCELLED'].includes(i.stage.kind)) throw shut('البلاغ مغلق، ولا تُضاف له مرفقات.', 'The issue is closed; no attachments can be added.');
      return;
    }
    if (entity === 'accident') return; // addAccidentFiles يفحص الصلاحية وإغلاق الحادث
    if (entity === 'custody') {
      if (!ctx.perms.has('driver.handover')) throw new ForbiddenError();
      const c = await prisma.custody.findUniqueOrThrow({ where: { id: entityId }, select: { status: true } });
      if (!['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'].includes(c.status)) throw shut('العهدة مغلقة، ولا تُضاف لها صور.', 'The custody is closed; no photos can be added.');
      return;
    }
    throw new ForbiddenError();
  }
  const need = { vehicle: 'vehicles.manage', contract: 'contracts.manage', issue: 'issues.manage', expense: 'expenses.create', settlement: 'expenses.create', custody: 'custody.manage', accident: 'accidents.manage' } as const;
  const perm = need[entity as keyof typeof need];
  if (!perm || !ctx.perms.has(perm)) throw new ForbiddenError();
  await assertNotDecided(ctx, entity, entityId, prisma);
}

/** مصروف أو تسوية صدر فيها قرار: المستند جزء مما قرره المالك، فلا يضيفه غيره بعد القرار */
async function assertNotDecided(ctx: Ctx, entity: Entity, id: number, db: Tx) {
  if (ctx.kind === 'OWNER' || (entity !== 'expense' && entity !== 'settlement')) return;
  const r = entity === 'expense' ? await db.expense.findUniqueOrThrow({ where: { id }, select: { status: true } }) : await db.settlement.findUniqueOrThrow({ where: { id }, select: { status: true } });
  if (r.status !== 'PENDING' && r.status !== 'RETURNED') throw new DomainError('صدر القرار في هذا السجل، وإضافة مستند له للمالك فقط. المصروف المعتمد يعيده المالك للمراجعة أولًا.', 'This record is already decided, so only the owner can add a document. For an approved expense, ask the owner to return it for review first.', 'DECIDED');
}

/** صور العهد مع مناسبتها: الاستلام، أو طلب التسليم الحالي، أو ما بينهما (طلب سابق رُفض). للموظفين فقط. */
export async function custodyPhotos(ctx: Ctx, custodies: { id: number; startAt: Date | null; returnRequestedAt: Date | null }[]) {
  const out = new Map<number, { id: number; fileName: string; at: Date; phase: 'PICKUP' | 'RETURN' | 'EARLIER' }[]>();
  if (!custodies.length || ctx.kind === 'DRIVER' || !(ctx.perms.has('custody.manage') || ctx.perms.has('vehicles.view'))) return out;
  const by = new Map(custodies.map((c) => [c.id, c]));
  for (const a of await prisma.attachment.findMany({ where: { companyId: ctx.user.companyId, entity: 'custody', entityId: { in: [...by.keys()] } }, orderBy: { id: 'asc' } })) {
    const c = by.get(a.entityId)!, at = a.createdAt.getTime();
    // الصورة تُحفظ مع طلبها في معاملة واحدة، فيكفي وقتها لمعرفة مناسبتها
    const phase = c.returnRequestedAt && at >= c.returnRequestedAt.getTime() - 5000 ? 'RETURN' : c.startAt && at > c.startAt.getTime() + 60_000 ? 'EARLIER' : 'PICKUP';
    out.set(a.entityId, [...(out.get(a.entityId) ?? []), { id: a.id, fileName: a.fileName, at: a.createdAt, phase }]);
  }
  return out;
}

/**
 * المندوب يرى في بلاغه وحادثه ما رفعه هو فقط: ما يضيفه الموظفون (تقرير نجم، هوية الطرف الآخر، فاتورة الورشة) شأن إداري.
 * يطابق سجل الأحداث الذي يخفي عنه ملاحظات الموظفين.
 */
const ownUploadsOnly = (ctx: Ctx, entity: string) => ctx.kind === 'DRIVER' && (entity === 'accident' || entity === 'issue');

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
  if (ownUploadsOnly(ctx, a.entity) && a.uploadedById !== ctx.user.id) throw new ForbiddenError();
  const buf = await readFile(path.join(storageDir(), path.basename(a.storageKey)));
  return { a, buf };
}

export async function listAttachments(ctx: Ctx, entity: Entity, entityId: number) {
  if (!(await canAccessEntity(ctx, entity, entityId))) return [];
  return prisma.attachment.findMany({ where: { companyId: ctx.user.companyId, entity, entityId, ...(ownUploadsOnly(ctx, entity) ? { uploadedById: ctx.user.id } : {}) }, orderBy: { id: 'asc' } });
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
