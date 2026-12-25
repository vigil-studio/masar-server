'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { checkLogin, DEVICE_COOKIE, deviceToken, normalizePhone } from '@/lib/auth';
import { randomUUID } from 'node:crypto';
import { cookieSecure, getSession, SESSION_TTL } from '@/lib/session';
import { prisma } from '@/lib/db';
import { getCtx } from '@/lib/current';
import { clientIp } from '@/lib/ip';
import { DomainError } from '@/lib/errors';
import { getLocale } from '@/lib/i18n';
import { changeOwnPassword } from '@/server/users';
import type { ActionState } from './_run';

export async function loginAction(_: ActionState, f: FormData): Promise<ActionState> {
  const locale = await getLocale();
  const h = await headers();
  const ip = clientIp(h.get('x-forwarded-for'));
  let dest = '/';
  try {
    const jar = await cookies();
    const u = await checkLogin(String(f.get('phone') ?? ''), String(f.get('password') ?? ''), ip, jar.get(DEVICE_COOKIE)?.value);
    jar.set(DEVICE_COOKIE, deviceToken(normalizePhone(u.phone) ?? u.phone), { httpOnly: true, sameSite: 'strict', secure: await cookieSecure(), path: '/', maxAge: 60 * 60 * 24 * 180 });
    const s = await getSession();
    s.uid = u.id;
    s.sv = u.sessionVersion;
    s.k = 'web';
    s.sid = randomUUID();
    await s.save();
    dest = u.mustChangePassword ? '/change-password' : '/';
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: locale === 'ar' ? e.ar : e.en, at: Date.now() };
    console.error('[login]', e instanceof Error ? e.message : e);
    return { ok: false, error: locale === 'ar' ? 'تعذر تسجيل الدخول.' : 'Sign-in failed.', at: Date.now() };
  }
  redirect(dest);
}

async function revokeSession(sid: string, ttl: number) {
  const now = Date.now();
  await prisma.$transaction(async (tx) => {
    await tx.revokedSession.deleteMany({ where: { expiresAt: { lt: new Date(now) } } });
    await tx.revokedSession.upsert({ where: { sid }, create: { sid, expiresAt: new Date(now + ttl * 1000) }, update: {} });
  });
}

export async function logoutAction() {
  const s = await getSession();
  // مسح الكوكي لا يكفي: نسخة مسروقة منه تبقى صالحة حتى تنتهي مدتها، فنلغي الجلسة نفسها في الخادم
  if (s.sid) await revokeSession(s.sid, SESSION_TTL);
  s.destroy();
  redirect('/login');
}

export async function changePasswordAction(_: ActionState, f: FormData): Promise<ActionState> {
  const locale = await getLocale();
  const ctx = await getCtx();
  if (!ctx) redirect('/login');
  const next = String(f.get('next') ?? '');
  if (next !== String(f.get('confirm') ?? '')) return { ok: false, error: locale === 'ar' ? 'التأكيد لا يطابق كلمة المرور الجديدة.' : 'Confirmation does not match.', at: Date.now() };
  try {
    const sv = await changeOwnPassword(ctx, String(f.get('current') ?? ''), next);
    const s = await getSession();
    s.sv = sv;
    await s.save();
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: locale === 'ar' ? e.ar : e.en, at: Date.now() };
    throw e;
  }
  redirect('/');
}

export async function setLangAction(f: FormData) {
  const lang = f.get('lang') === 'en' ? 'en' : 'ar';
  (await cookies()).set('masar_lang', lang, { path: '/', maxAge: 60 * 60 * 24 * 365, sameSite: 'lax', httpOnly: false });
  const back = String(f.get('back') ?? '/');
  redirect(back.startsWith('/') && !back.startsWith('//') ? back : '/');
}
