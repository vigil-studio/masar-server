import 'server-only';
import { revalidatePath } from 'next/cache';
import { cookies } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { getCtx } from '@/lib/current';
import { DomainError } from '@/lib/errors';
import { getLocale } from '@/lib/i18n';
import type { Ctx } from '@/lib/auth';

export type ActionState = { ok: boolean; error?: string; message?: string; data?: Record<string, unknown>; at?: number } | null;

/** يشغّل إجراء الخادم: يتحقق من الجلسة ويحوّل الأخطاء لرسالة مفهومة بلغة الواجهة */
export async function run(fn: (ctx: Ctx, t: (ar: string, en: string) => string) => Promise<{ message?: string; data?: Record<string, unknown> } | void>, revalidate: string | string[] = '/'): Promise<ActionState> {
  const locale = await getLocale();
  const t = (ar: string, en: string) => (locale === 'ar' ? ar : en);
  try {
    const ctx = await getCtx();
    if (!ctx) return { ok: false, error: t('انتهت الجلسة. سجّل الدخول من جديد.', 'Session expired. Please sign in again.'), at: Date.now() };
    if (ctx.user.mustChangePassword) return { ok: false, error: t('غيّر كلمة المرور المؤقتة أولًا.', 'Change your temporary password first.'), at: Date.now() };
    const r = await fn(ctx, t);
    const message = r?.message ?? t('تم الحفظ.', 'Saved.');
    // إشعار نجاح عام يظهر أعلى الصفحة حتى لو اختفى النموذج بعد التحديث
    (await cookies()).set('masar_flash', encodeURIComponent(`${Date.now()}|${message}`), { path: '/', maxAge: 30, sameSite: 'strict', httpOnly: false });
    for (const p of Array.isArray(revalidate) ? revalidate : [revalidate]) revalidatePath(p, 'layout');
    return { ok: true, message, data: r?.data, at: Date.now() };
  } catch (e) {
    unstable_rethrow(e);
    // تعارض: الصفحة المعروضة قديمة، فنحدّثها مع الرسالة ليرى الحالة الفعلية
    // والرسالة تظهر أيضًا أعلى الصفحة: التحديث قد يزيل النموذج نفسه فتختفي معه، ويظن المستخدم أن قراره نُفّذ
    if (e instanceof DomainError && e.code === 'CONFLICT') {
      (await cookies()).set('masar_flash', encodeURIComponent(`!${Date.now()}|${locale === 'ar' ? e.ar : e.en}`), { path: '/', maxAge: 30, sameSite: 'strict', httpOnly: false });
      for (const p of Array.isArray(revalidate) ? revalidate : [revalidate]) revalidatePath(p, 'layout');
    }
    if (e instanceof DomainError) return { ok: false, error: locale === 'ar' ? e.ar : e.en, data: { code: e.code }, at: Date.now() };
    console.error('[action]', e instanceof Error ? e.message : e);
    return { ok: false, error: t('حدث خطأ غير متوقع. لم يُحفظ شيء.', 'Unexpected error. Nothing was saved.'), at: Date.now() };
  }
}

export const fd = {
  str: (f: FormData, k: string) => String(f.get(k) ?? '').trim(),
  int: (f: FormData, k: string) => {
    const s = String(f.get(k) ?? '').trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[,٬\s]/g, '');
    if (s === '') return null;
    return /^-?\d+$/.test(s) ? Number(s) : NaN;
  },
  bool: (f: FormData, k: string) => f.get(k) === 'on' || f.get(k) === 'true' || f.get(k) === '1',
  files: (f: FormData, k: string) => f.getAll(k).filter((x): x is File => typeof x === 'object' && x !== null && 'size' in x && (x as File).size > 0),
  id: (f: FormData, k: string) => {
    const n = Number(f.get(k));
    return Number.isInteger(n) && n > 0 ? n : -1;
  },
};
