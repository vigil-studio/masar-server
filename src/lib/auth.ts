import { isSharedDemoAccount } from './online';
import bcrypt from 'bcryptjs';
import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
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

/** sid: معرّف الجلسة أو الرمز. إن سُجّل خروجه فهو ملغى حتى لو لم تنتهِ مدته. */
export async function loadCtx(uid: number, sv?: number, sid?: string): Promise<Ctx | null> {
  const [u, revoked] = await Promise.all([
    prisma.user.findUnique({ where: { id: uid }, include: { role: true } }),
    sid ? prisma.revokedSession.findUnique({ where: { sid } }) : null,
  ]);
  if (!u || !u.active || revoked) return null;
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
  if (typeof pw !== 'string' || pw.length < 8 || pw.length > 128 || !/[A-Za-z\u0621-\u064A]/.test(pw) || !/[0-9\u0660-\u0669\u06F0-\u06F9]/.test(pw)) {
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
/** أطول كلمة مرور تُفحص: ما زاد يُرفض قبل أي حساب (bcrypt يبني مصفوفة بطول النص، ونص بعشرات الميجابايت يستنزف الذاكرة) */
export const MAX_PASSWORD = 128;
// الخادم عملية واحدة (SQLite محلي)، فالطابور في الذاكرة يكفي
let slowLane: Promise<void> = Promise.resolve();
let slowQueue = 0;

/**
 * بصمة وهمية صحيحة الشكل (60 حرفًا وبنفس الكلفة): تُقارن بها كلمة المرور حين لا يوجد مستخدم أو لا كلمة مرور له،
 * فيأخذ الرقم غير المسجل زمن الرقم المسجل نفسه ولا يُعرف من زمن الرد أي الأرقام مسجل.
 */
let dummy: Promise<string> | undefined;
const dummyHash = () => (dummy ??= bcrypt.hash(randomBytes(24).toString('base64'), 11));
const isBcrypt = (h: string | null | undefined): h is string => typeof h === 'string' && /^\$2[aby]\$\d\d\$.{53}$/.test(h);
/** مقارنة بزمن ثابت تقريبًا سواء وُجدت بصمة صالحة أم لا */
export async function verifyOrDummy(pw: string, hash: string | null | undefined) {
  if (isBcrypt(hash)) return verifyPassword(pw, hash);
  await verifyPassword(pw, await dummyHash());
  return false;
}

/**
 * «جهاز معروف»: بعد دخول ناجح نضع كوكي موقّعًا يربط الجهاز برقم الجوال.
 * - محاولات هذا الرقم من هذا الجهاز لا تدخل طابور الحد العام، فلا يستطيع مهاجم ملء الطابور ومنع المستخدمين المعروفين.
 * - ولها رصيد محاولات مستقل عن رصيد الأجهزة الغريبة: من يعرف رقم جوالك فقط يقفل الأجهزة الغريبة، لا جهازك.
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

const tooMany = () => new DomainError('محاولات كثيرة. حاول بعد 15 دقيقة.', 'Too many attempts. Try again in 15 minutes.', 'RATE_LIMIT');
let lastPrune = 0;
/**
 * محاولات محجوزة لم تنتهِ مطابقة كلمتها بعد. تُحسب ضمن الحد، لكنها ليست فشلًا: من بلغ الحد بسببها ينتظر نتيجتها،
 * فلا يرى مستخدم كتب كلمته الصحيحة مرتين «محاولات كثيرة، حاول بعد 15 دقيقة».
 */
const checking = new Map<string, number>();
class StillChecking extends Error {}
/** بلغ الفشل العام حده: تُحوَّل المحاولة إلى الطابور البطيء */
class GoSlow extends Error {}
/** أكثر ما يُستثنى من المحاولات الجارية في الحد العام: دخول جماعي سليم لا يبطئ أحدًا، وهجوم متزامن لا يتجاوز الحد إلا بهذا القدر */
const GLOBAL_GRACE = 40;
const MAX_WAITING = 50;
let waiting = 0;
const busy = () => new DomainError('طلبات دخول كثيرة الآن. أعد المحاولة بعد لحظات.', 'Many sign-ins right now. Try again in a moment.', 'RATE_LIMIT');
/**
 * يحجز المحاولة قبل فحص كلمة المرور: العدّ والتسجيل في معاملة واحدة (والمعاملات مصفوفة داخل العملية)،
 * فلا تمر مئة محاولة متزامنة من الحد لأن كلًّا منها عدّ قبل أن تُسجَّل الأخرى. المحاولة تُسجَّل فاشلة ثم تُعلَّم ناجحة عند النجاح.
 */
async function reserve(limits: { key: string; max: number }[], extra: string[] = [], o: { track?: boolean; globalMax?: number } = {}): Promise<{ ids: number[]; release: () => void }> {
  const since = new Date(Date.now() - WINDOW_MS), keys = [...limits.map((l) => l.key), ...extra];
  let counted = false;
  const release = () => {
    if (!counted) return;
    counted = false;
    for (const key of keys) { const n = (checking.get(key) ?? 1) - 1; if (n > 0) checking.set(key, n); else checking.delete(key); }
  };
  try {
    const ids = await prisma.$transaction(async (tx) => {
      const fails = (key: string) => tx.loginAttempt.count({ where: { key, ok: false, at: { gte: since } } });
      if (o.globalMax != null && (await fails('global')) - Math.min(checking.get('global') ?? 0, GLOBAL_GRACE) >= o.globalMax) throw new GoSlow();
      for (const { key, max } of limits) {
        const n = await fails(key);
        if (n >= max) throw n - (checking.get(key) ?? 0) >= max ? tooMany() : new StillChecking();
      }
      if (o.track) { counted = true; for (const key of keys) checking.set(key, (checking.get(key) ?? 0) + 1); }
      // السجل لا يكبر بلا حد: ما مضى عليه يوم يُحذف، مرة كل ساعة على الأكثر
      if (Date.now() - lastPrune > 3600_000) { lastPrune = Date.now(); await tx.loginAttempt.deleteMany({ where: { at: { lt: new Date(Date.now() - 86400_000) } } }); }
      const rows = await tx.loginAttempt.createManyAndReturn({ data: keys.map((key) => ({ key, ok: false })), select: { id: true } });
      return rows.map((r) => r.id);
    });
    return { ids, release };
  } catch (e) { release(); throw e; } // معاملة لم تُحفظ لا تترك محاولة محسوبة جارية إلى الأبد
}
/** النجاح يُكتب داخل طابور المعاملات أيضًا: كتابة خارجه تنافسه على قفل SQLite، فيفشل دخول صحيح وقت الذروة */
const markOk = (ids: number[], userId?: number) => prisma.$transaction(async (tx) => {
  await tx.loginAttempt.updateMany({ where: { id: { in: ids } }, data: { ok: true } });
  if (userId) await tx.user.update({ where: { id: userId }, data: { lastLoginAt: new Date() } });
});

/** حد محاولات لعملية حساسة غير الدخول (مثل كلمة المرور الحالية عند تغييرها). يرجع دالة تُستدعى عند النجاح. */
export async function throttle(key: string, max = MAX_FAIL) {
  const { ids } = await reserve([{ key, max }]);
  return () => markOk(ids);
}

/** التحقق من الدخول مع منع المحاولات المتكررة لكل رقم ولكل عنوان */
export async function checkLogin(phoneRaw: string, password: string, ip: string | null, deviceTokenValue?: string | null) {
  const badLogin = () => new DomainError('رقم الجوال أو كلمة المرور غير صحيحة.', 'Incorrect phone number or password.', 'BAD_LOGIN');
  if (typeof phoneRaw !== 'string' || typeof password !== 'string' || phoneRaw.length > 32) throw badLogin();
  const phone = normalizePhone(phoneRaw) ?? phoneRaw.slice(0, 20);
  const known = isKnownDevice(phone, deviceTokenValue);
  const limits = [
    ...(isSharedDemoAccount(phone) ? [] : [{ key: known ? `phone:${phone}:known` : `phone:${phone}`, max: MAX_FAIL }]),
    ...(ip ? [{ key: `ip:${ip.slice(0, 64)}`, max: MAX_FAIL_IP }] : []),
  ];
  // الحد العام: عند كثرة الفشل تمر محاولات الأجهزة غير المعروفة واحدة واحدة بتأخير ثابت (لا يمكن موازاتها)،
  // وطابور الانتظار محدود؛ ما زاد عنه يُرفض مؤقتًا. الأجهزة المعروفة لرقمها لا تدخل الطابور.
  // القرار داخل معاملة الحجز نفسها: قرار قبلها كانت تمر منه كل المحاولات المتزامنة معًا.
  try {
    return await finishLogin(phone, password, limits, known ? undefined : MAX_FAIL_GLOBAL);
  } catch (e) {
    if (!(e instanceof GoSlow)) throw e;
    if (slowQueue >= SLOW_QUEUE_MAX) throw new DomainError('المنصة مشغولة بمحاولات دخول كثيرة. حاول بعد دقيقة.', 'Too many login attempts right now. Try again in a minute.', 'RATE_LIMIT');
    slowQueue++;
    const prev = slowLane;
    let release!: () => void;
    slowLane = new Promise<void>((r) => (release = r));
    try {
      await prev;
      await new Promise((r) => setTimeout(r, GLOBAL_DELAY_MS));
      return await finishLogin(phone, password, limits);
    } finally {
      slowQueue--;
      release();
    }
  }
}

async function finishLogin(phone: string, password: string, limits: { key: string; max: number }[], globalMax?: number) {
  const { ids, release } = await reserveOrWait(limits, globalMax);
  try {
    const u = await prisma.user.findUnique({ where: { phone } });
    // كلمة أطول من الحد لا تُحسب بصمتها أصلًا: محاولة فاشلة محسوبة بلا كلفة
    const ok = password.length <= MAX_PASSWORD && (await verifyOrDummy(password, u?.passwordHash));
    if (!u || !u.active || !ok) throw new DomainError('رقم الجوال أو كلمة المرور غير صحيحة.', 'Incorrect phone number or password.', 'BAD_LOGIN');
    await markOk(ids, u.id);
    return u;
  } finally {
    release();
  }
}

/** يحجز المحاولة، وينتظر إن كان الحد بلغته محاولات ما زالت تُفحص. الانتظار محدود بالوقت وبعدد المنتظرين. */
async function reserveOrWait(limits: { key: string; max: number }[], globalMax?: number) {
  const until = Date.now() + 10_000;
  for (;;) {
    try { return await reserve(limits, ['global'], { track: true, globalMax }); } catch (e) { if (!(e instanceof StillChecking)) throw e; }
    if (Date.now() > until || waiting >= MAX_WAITING) throw busy();
    waiting++;
    try { await new Promise((r) => setTimeout(r, 100)); } finally { waiting--; }
  }
}
