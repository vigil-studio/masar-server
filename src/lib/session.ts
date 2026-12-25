import { getIronSession, type SessionOptions } from 'iron-session';
import { cookies, headers } from 'next/headers';

/** k يميّز جلسة الواجهة عن رمز API: الختم واحد والسر واحد، فبلا هذا الحقل يُقبل أحدهما مكان الآخر. sid لإلغاء الجلسة عند الخروج. */
export type SessionData = { uid?: number; sv?: number; k?: 'web'; sid?: string };
export const SESSION_TTL = 60 * 60 * 12;

/**
 * هل تُرسل الكوكيز مع علامة Secure؟
 * COOKIE_SECURE=true يفرضها، و=false يلغيها. بلا قيمة: تُفعَّل تلقائيًا متى وصل الطلب عبر https (ترويسة الوكيل)،
 * فلا يبقى نشر حقيقي بلا حماية لأن أحدًا نسي المتغير، ويبقى التشغيل المحلي عبر http يعمل.
 */
export async function cookieSecure() {
  const v = process.env.COOKIE_SECURE;
  if (v === 'true') return true;
  if (v === 'false') return false;
  return ((await headers()).get('x-forwarded-proto') ?? '').split(',')[0].trim() === 'https';
}

export async function sessionOptions(): Promise<SessionOptions> {
  const secret = process.env.SESSION_SECRET;
  if (!secret || secret.length < 32) throw new Error('SESSION_SECRET must be set (32+ chars). See .env.example');
  return {
    password: secret,
    cookieName: 'masar_session',
    ttl: SESSION_TTL,
    cookieOptions: { httpOnly: true, sameSite: 'strict', secure: await cookieSecure(), path: '/' },
  };
}
export async function getSession() {
  return getIronSession<SessionData>(await cookies(), await sessionOptions());
}
