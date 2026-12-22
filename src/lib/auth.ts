import { isSharedDemoAccount } from './online';
import bcrypt from 'bcryptjs';
import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';
import { prisma } from './db';
import { effectivePerms, type Perm, type RoleKind } from './perms';
import { DomainError, ForbiddenError } from './errors';

export type Ctx = {
  user: { id: number; companyId: number; name: string; phone: string; driverCode: string | null; roleId: number; mustChangePassword: boolean; locale: string };
  kind: RoleKind;
  roleName: { ar: string; en: string };
  perms: Set<Perm>;
};

export function can(ctx: Ctx, p: Perm) {
  return ctx.perms.has(p);
}
export function requirePerm(ctx: Ctx, ...ps: Perm[]) {
  for (const p of ps) if (!ctx.perms.has(p)) throw new ForbiddenError();
}
export function requireOwner(ctx: Ctx) {
  if (ctx.kind !== 'OWNER') throw new ForbiddenError();
}
export function requireStaff(ctx: Ctx) {
  if (ctx.kind === 'DRIVER') throw new ForbiddenError();
}
export function requireDriver(ctx: Ctx) {
  if (ctx.kind !== 'DRIVER') throw new ForbiddenError();
}

export async function loadCtx(uid: number, sv?: number): Promise<Ctx | null> {
  const u = await prisma.user.findUnique({ where: { id: uid }, include: { role: true } });
  if (!u || !u.active) return null;
  if (sv !== undefined && sv !== u.sessionVersion) return null;
  return {
    user: { id: u.id, companyId: u.companyId, name: u.name, phone: u.phone, driverCode: u.driverCode, roleId: u.roleId, mustChangePassword: u.mustChangePassword, locale: u.locale },
    kind: u.role.kind as RoleKind,
    roleName: { ar: u.role.nameAr, en: u.role.nameEn },
    perms: effectivePerms(u.role.kind, u.role.permissions),
  };
}

export function normalizePhone(input: string): string | null {
  const s = String(input ?? '').replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[\s-]/g, '');
  let m = /^(?:\+?966|00966)?0?(5\d{8})$/.exec(s);
  return m ? '0' + m[1] : null;
}

export function validatePassword(pw: string) {
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128 || !/[A-Za-z؀-ۿ]/.test(pw) || !/\d/.test(pw)) {
    throw new DomainError('كلمة المرور 8 أحرف على الأقل وتحتوي حرفًا ورقمًا.', 'Password must be 8+ characters with a letter and a number.');
  }
}
export const hashPassword = (pw: string) => bcrypt.hash(pw, 11);
export const verifyPassword = (pw: string, h: string) => bcrypt.compare(pw, h);

/** كلمة مرور مؤقتة قابلة للنطق: تُعرض مرة واحدة لمن أنشأها */
export function tempPassword(): string {
  const letters = 'abcdefghjkmnpqrstuvwxyz';
  let s = '';
  for (let i = 0; i < 4; i++) s += letters[randomInt(letters.length)];
  return `${s}-${randomInt(1000, 9999)}-${randomInt(10, 99)}`;
}

const WINDOW_MS = 15 * 60_000;
const MAX_FAIL = 5;
const MAX_FAIL_IP = 20;
/** حد عام للمحاولات الفاشلة: عند تجاوزه تمر المحاولات بالتسلسل (محاولة كل 3 ثوانٍ كحد أقصى) */
const MAX_FAIL_GLOBAL = 200;
const GLOBAL_DELAY_MS = 3000;
const SLOW_QUEUE_MAX = 10;
// الخادم عملية واحدة (SQLite محلي)، فالطابور في الذاكرة يكفي
let slowLane: Promise<void> = Promise.resolve();
let slowQueue = 0;

/** التحقق من الدخول مع منع المحاولات المتكررة لكل رقم ولكل عنوان */
/**
 * «جهاز معروف»: بعد دخول ناجح نضع كوكي موقّعًا يربط الجهاز برقم الجوال.
 * محاولات هذا الرقم من هذا الجهاز لا تدخل طابور الحد العام، فلا يستطيع مهاجم ملء الطابور
 * ومنع المستخدمين المعروفين من الدخول. حد المحاولات لكل رقم يبقى ساريًا على الجميع.
 */
const DEVICE_COOKIE = 'masar_device';
function deviceSig(phone: string) {
  return createHmac('sha256', process.env.SESSION_SECRET ?? '').update(`device:${phone}`).digest('base64url');
}
export function deviceToken(phone: string) {
  return deviceSig(phone);
}
export function isKnownDevice(phone: string, token: string | undefined | null) {
  if (!token || !process.env.SESSION_SECRET) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(deviceSig(phone));
  return a.length === b.length && timingSafeEqual(a, b);
}
export { DEVICE_COOKIE };

export async function checkLogin(phoneRaw: string, password: string, ip: string | null, deviceTokenValue?: string | null) {
  const phone = normalizePhone(phoneRaw) ?? String(phoneRaw).slice(0, 20);
  const since = new Date(Date.now() - WINDOW_MS);
  const keys = [...(isSharedDemoAccount(phone) ? [] : [`phone:${phone}`]), ...(ip ? [`ip:${ip}`] : [])];
  for (const key of keys) {
    const fails = await prisma.loginAttempt.count({ where: { key, ok: false, at: { gte: since } } });
    if (fails >= (key.startsWith('ip:') ? MAX_FAIL_IP : MAX_FAIL)) {
      throw new DomainError('محاولات كثيرة. حاول بعد 15 دقيقة.', 'Too many attempts. Try again in 15 minutes.', 'RATE_LIMIT');
    }
  }
  // الحد العام: عند كثرة الفشل تمر محاولات الأجهزة غير المعروفة واحدة واحدة بتأخير ثابت (لا يمكن موازاتها)،
  // وطابور الانتظار محدود؛ ما زاد عنه يُرفض مؤقتًا. الأجهزة المعروفة لرقمها لا تدخل الطابور.
  const globalFails = await prisma.loginAttempt.count({ where: { key: 'global', ok: false, at: { gte: since } } });
  const known = isKnownDevice(phone, deviceTokenValue);
  if (globalFails >= MAX_FAIL_GLOBAL && !known) {
    if (slowQueue >= SLOW_QUEUE_MAX) throw new DomainError('المنصة مشغولة بمحاولات دخول كثيرة. حاول بعد دقيقة.', 'Too many login attempts right now. Try again in a minute.', 'RATE_LIMIT');
    slowQueue++;
    const prev = slowLane;
    let release!: () => void;
    slowLane = new Promise<void>((r) => (release = r));
    try {
      await prev;
      await new Promise((r) => setTimeout(r, GLOBAL_DELAY_MS));
      return await finishLogin(phone, password, keys);
    } finally {
      slowQueue--;
      release();
    }
  }
  return finishLogin(phone, password, keys);
}

async function finishLogin(phone: string, password: string, keys: string[]) {
  const u = await prisma.user.findUnique({ where: { phone } });
  // نقارن دائمًا لتقليل فرق التوقيت بين رقم موجود وغير موجود
  const ok = await verifyPassword(password ?? '', u?.passwordHash ?? '$2b$11$invalidinvalidinvalidinvalidinvalidinvalidinvalidinv');
  const success = !!u && u.active && ok;
  await prisma.loginAttempt.createMany({ data: [...keys, 'global'].map((key) => ({ key, ok: success })) });
  if (!success) throw new DomainError('رقم الجوال أو كلمة المرور غير صحيحة.', 'Incorrect phone number or password.', 'BAD_LOGIN');
  await prisma.user.update({ where: { id: u.id }, data: { lastLoginAt: new Date() } });
  return u;
}
