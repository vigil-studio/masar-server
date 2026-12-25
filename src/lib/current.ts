import 'server-only';
import { redirect } from 'next/navigation';
import { cache } from 'react';
import { getSession } from './session';
import { loadCtx, type Ctx } from './auth';

export const getCtx = cache(async (): Promise<Ctx | null> => {
  const s = await getSession();
  // جلسة واجهة فقط: رمز API الموضوع في الكوكي لا يُقبل هنا
  if (!s.uid || s.k !== 'web' || s.sv === undefined) return null;
  return loadCtx(s.uid, s.sv, s.sid);
});

/** للصفحات: يعيد التوجيه للدخول أو لتغيير كلمة المرور */
export async function pageCtx(opts: { allowMustChange?: boolean } = {}): Promise<Ctx> {
  const ctx = await getCtx();
  if (!ctx) redirect('/login');
  if (ctx.user.mustChangePassword && !opts.allowMustChange) redirect('/change-password');
  return ctx;
}
export async function staffCtx(): Promise<Ctx> {
  const ctx = await pageCtx();
  if (ctx.kind === 'DRIVER') redirect('/driver');
  return ctx;
}
export async function driverCtx(): Promise<Ctx> {
  const ctx = await pageCtx();
  if (ctx.kind !== 'DRIVER') redirect('/dashboard');
  return ctx;
}
