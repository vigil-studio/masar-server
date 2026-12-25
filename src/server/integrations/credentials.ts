import { sealData, unsealData } from 'iron-session';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requireOwner } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import type { ProviderKey } from './types';

/**
 * مفاتيح المزوّدين يدخلها المالك من صفحة الربط.
 * - تُحفظ مشفّرة وموقّعة (iron) بمفتاح مشتق من SESSION_SECRET، ومقيّدة بالشركة والمزوّد. تغيير السر يعني إدخالها من جديد.
 * - السر لا يعود للمتصفح أبدًا ولا يُكتب في سجل التدقيق؛ تظهر فقط حالة «محفوظ».
 * - مغلقة في مساحة العرض: دخولها متاح لأكثر من شخص، فلا يصح أن تحمل مفتاحًا حقيقيًا.
 */
export type Field = { key: string; ar: string; en: string; secret?: boolean; required?: boolean; url?: boolean };
export const CREDENTIAL_FIELDS: Partial<Record<ProviderKey, Field[]>> = {
  PETROAPP: [
    { key: 'baseUrl', ar: 'عنوان الخدمة الرسمي', en: 'Official service URL', required: true, url: true },
    { key: 'username', ar: 'اسم مستخدم خدمة الويب', en: 'Web-service username', required: true },
    { key: 'password', ar: 'كلمة مرور خدمة الويب', en: 'Web-service password', required: true, secret: true },
    { key: 'statuses', ar: 'حالات الفاتورة المقبولة (بفواصل)', en: 'Accepted bill statuses (comma separated)' },
  ],
  WAIE: [
    { key: 'apiKey', ar: 'مفتاح API', en: 'API key', required: true, secret: true },
    { key: 'baseUrl', ar: 'عنوان الخدمة، إن وُجد', en: 'Service URL, if given', url: true },
  ],
  AWTL: [
    { key: 'apiKey', ar: 'مفتاح API', en: 'API key', required: true, secret: true },
    { key: 'username', ar: 'اسم المستخدم، إن وُجد', en: 'Username, if given' },
    { key: 'baseUrl', ar: 'عنوان الخدمة، إن وُجد', en: 'Service URL, if given', url: true },
  ],
};
export type Credentials = Record<string, string>;
type Payload = { c: number; p: string; v: Credentials };

function password() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars). See .env.example');
  return `${s}:provider-credentials`;
}
/** فحص شكل العنوان عند الحفظ: https واسم عام. المنع الفعلي للعناوين الداخلية وقت الاتصال في outbound.ts */
export function publicHttps(raw: string): string | null {
  let u: URL;
  try { u = new URL(raw); } catch { return null; }
  const h = u.hostname.toLowerCase().replace(/\.$/, '');
  if (u.protocol !== 'https:' || u.port || u.username || u.password || u.search || u.hash) return null;
  if (!h.includes('.') || h.includes(':') || /^[\d.]+$/.test(h) || /(^|\.)(localhost|local|internal|lan|home|arpa)$/.test(h)) return null;
  return `${u.origin}${u.pathname}`.replace(/\/+$/, '');
}

async function open(companyId: number, provider: string, sealed: string): Promise<Credentials | null> {
  try {
    const d = await unsealData<Partial<Payload>>(sealed, { password: password(), ttl: 0 });
    return d.c === companyId && d.p === provider && d.v ? d.v : null;
  } catch { return null; }
}
/**
 * حالة المفاتيح المحفوظة. «لا يوجد سجل» غير «سجل تعذّرت قراءته» (تغيّر SESSION_SECRET أو نُقل السجل):
 * الثاني لا يُعوَّض بأي مصدر آخر للمفاتيح، بل يوقف الربط حتى يعيد المالك إدخالها.
 */
export type SavedCredentials = { state: 'NONE' } | { state: 'UNREADABLE' } | { state: 'OK'; values: Credentials; version: string };
export async function savedCredentials(companyId: number, provider: ProviderKey): Promise<SavedCredentials> {
  const row = await prisma.providerCredential.findUnique({ where: { companyId_provider: { companyId, provider } } });
  if (!row) return { state: 'NONE' };
  const values = await open(companyId, provider, row.sealed);
  return values ? { state: 'OK', values, version: `${row.id}:${row.updatedAt.getTime()}` } : { state: 'UNREADABLE' };
}
/** للخادم فقط: يستخدمها محوّل المزوّد. version يتغير مع كل حفظ. */
export async function loadCredentials(companyId: number, provider: ProviderKey): Promise<{ values: Credentials; version: string } | null> {
  const s = await savedCredentials(companyId, provider);
  return s.state === 'OK' ? { values: s.values, version: s.version } : null;
}

/** من يحتفظ بمحوّل في الذاكرة (registry.ts) يسجّل هنا ليُسقطه عند حفظ المفاتيح أو إزالتها، فلا يبقى سر أو رمز دخول قديم في الذاكرة */
type Listener = (companyId: number, provider: ProviderKey) => void;
const listeners = new Set<Listener>();
export function onCredentialsChanged(fn: Listener) { listeners.add(fn); }
const changedFor = (companyId: number, provider: ProviderKey) => { for (const fn of listeners) fn(companyId, provider); };

export type CredentialView = { provider: ProviderKey; fields: (Field & { value: string; saved: boolean })[]; updatedAt: Date | null; unreadable: boolean };
/** ما تعرضه الصفحة للمالك: القيم غير السرية، ومن السر حالته فقط */
export async function credentialViews(ctx: Ctx): Promise<{ locked: boolean; items: CredentialView[] }> {
  requireOwner(ctx);
  const companyId = ctx.user.companyId;
  const [company, rows] = await Promise.all([prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { isDemo: true } }), prisma.providerCredential.findMany({ where: { companyId } })]);
  const items = await Promise.all((Object.entries(CREDENTIAL_FIELDS) as [ProviderKey, Field[]][]).map(async ([provider, fields]) => {
    const row = rows.find((r) => r.provider === provider), v = row ? await open(companyId, provider, row.sealed) : null;
    return { provider, updatedAt: row?.updatedAt ?? null, unreadable: !!row && !v, fields: fields.map((f) => ({ ...f, value: f.secret ? '' : v?.[f.key] ?? '', saved: !!v?.[f.key] })) };
  }));
  return { locked: company.isDemo, items };
}

async function editable(ctx: Ctx, provider: string) {
  requireOwner(ctx);
  const fields = Object.hasOwn(CREDENTIAL_FIELDS, provider) ? CREDENTIAL_FIELDS[provider as ProviderKey] : undefined;
  if (!fields) throw new NotFoundError();
  const { isDemo } = await prisma.company.findUniqueOrThrow({ where: { id: ctx.user.companyId }, select: { isDemo: true } });
  if (isDemo) throw new DomainError('الحفظ مقفل في نسخة العرض لأن دخولها متاح لأكثر من شخص. أدخل المفاتيح في مساحة الشركة الفعلية.', 'Saving is locked in the demo because several people can sign in. Enter keys in the real company workspace.', 'DEMO');
  return { provider: provider as ProviderKey, fields };
}

export async function saveCredentials(ctx: Ctx, providerRaw: string, input: Record<string, unknown>) {
  const { provider, fields } = await editable(ctx, providerRaw), companyId = ctx.user.companyId;
  const old = (await loadCredentials(companyId, provider))?.values ?? {}, next: Credentials = {};
  for (const f of fields) {
    let v = String(input[f.key] ?? '').trim();
    if (/[\u0000-\u001f\u007f]/.test(v) || v.length > 2000) throw new DomainError(`قيمة غير صحيحة: ${f.ar}.`, `Invalid value: ${f.en}.`, 'INVALID');
    if (f.url && v) {
      const u = publicHttps(v);
      if (!u) throw new DomainError('العنوان يجب أن يكون رابطًا عامًا يبدأ بـ https.', 'The URL must be a public https address.', 'BAD_URL');
      v = u;
    }
    if (!v && f.secret) v = old[f.key] ?? ''; // خانة السر الفارغة تعني: أبقِ المحفوظ
    if (!v && f.required) throw new DomainError(`مطلوب: ${f.ar}.`, `Required: ${f.en}.`, 'REQUIRED');
    if (v) next[f.key] = v;
  }
  // أي تغيير في العنوان مع إبقاء السر المحفوظ يرسله لجهة جديدة، فنطلبه من جديد. يشمل إضافة عنوان لأول مرة وحذفه.
  if ((old.baseUrl ?? '') !== (next.baseUrl ?? '') && fields.some((f) => f.secret && old[f.key] && !String(input[f.key] ?? '').trim())) {
    throw new DomainError('تغيّر عنوان الخدمة. أدخل المفتاح من جديد.', 'The service URL changed. Enter the key again.', 'SECRET_AGAIN');
  }
  const changed = fields.filter((f) => old[f.key] !== next[f.key]).map((f) => f.key);
  // إعادة إدخال القيم نفسها ليست «لا شيء»: المالك يطلب محاولة جديدة، فيُصفَّر التباعد ويُسقط المحوّل ورمز دخوله المحفوظ في الذاكرة
  const sealed = changed.length ? await sealData({ c: companyId, p: provider, v: next } satisfies Payload, { password: password(), ttl: 0 }) : null;
  await prisma.$transaction(async (tx) => {
    const row = sealed ? await tx.providerCredential.upsert({ where: { companyId_provider: { companyId, provider } }, create: { companyId, provider, sealed, updatedById: ctx.user.id }, update: { sealed, updatedById: ctx.user.id } }) : null;
    await tx.providerLink.updateMany({ where: { companyId, provider }, data: { failures: 0, nextRetryAt: null, lastErrorCode: null } });
    await audit(tx, { companyId, actorId: ctx.user.id, action: 'integration.credentials', entity: 'integration', entityId: row?.id, after: { provider, changed } });
  });
  changedFor(companyId, provider);
  return { changed };
}

export async function clearCredentials(ctx: Ctx, providerRaw: string) {
  const { provider } = await editable(ctx, providerRaw), companyId = ctx.user.companyId;
  await prisma.$transaction(async (tx) => {
    const r = await tx.providerCredential.deleteMany({ where: { companyId, provider } });
    if (!r.count) return;
    await tx.providerLink.updateMany({ where: { companyId, provider }, data: { enabled: false } });
    await audit(tx, { companyId, actorId: ctx.user.id, action: 'integration.credentials.clear', entity: 'integration', after: { provider } });
  });
  changedFor(companyId, provider);
}
