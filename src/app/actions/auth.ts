'use server';
import { cookies, headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { checkLogin, DEVICE_COOKIE, deviceToken, normalizePhone } from '@/lib/auth';
import { getSession } from '@/lib/session';
import { getCtx } from '@/lib/current';
import { DomainError } from '@/lib/errors';
import { getLocale } from '@/lib/i18n';
import { changeOwnPassword } from '@/server/users';
import type { ActionState } from './_run';

export async function loginAction(_: ActionState, f: FormData): Promise<ActionState> {
  const locale = await getLocale();
  const h = await headers();
  // لا نثق بعناوين X-Forwarded-For إلا خلف وكيل عكسي معروف (TRUST_PROXY=true)،
  // وحينها نأخذ آخر عنوان أضافه وكيلنا. بدونها لا يوجد عنوان موثوق فنعتمد على حد الرقم والحد العام.
  const ip = process.env.TRUST_PROXY === 'true' ? (h.get('x-forwarded-for')?.split(',').pop()?.trim() || null) : null;
  let dest = '/';
  try {
    const jar = await cookies();
    const u = await checkLogin(String(f.get('phone') ?? ''), String(f.get('password') ?? ''), ip, jar.get(DEVICE_COOKIE)?.value);
    jar.set(DEVICE_COOKIE, deviceToken(normalizePhone(u.phone) ?? u.phone), { httpOnly: true, sameSite: 'strict', secure: process.env.COOKIE_SECURE === 'true', path: '/', maxAge: 60 * 60 * 24 * 180 });
    const s = await getSession();
    s.uid = u.id;
    s.sv = u.sessionVersion;
    await s.save();
    dest = u.mustChangePassword ? '/change-password' : '/';
  } catch (e) {
    if (e instanceof DomainError) return { ok: false, error: locale === 'ar' ? e.ar : e.en, at: Date.now() };
    console.error('[login]', e instanceof Error ? e.message : e);
    return { ok: false, error: locale === 'ar' ? 'تعذر تسجيل الدخول.' : 'Sign-in failed.', at: Date.now() };
  }
  redirect(dest);
}

export async function logoutAction() {
  const s = await getSession();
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
