import { getCtx } from '@/lib/current';

export const dynamic = 'force-dynamic';
/** يسأله النموذج بعد إرسال فشل: أهي جلسة انتهت أم شبكة انقطعت؟ لا يكشف غير ذلك */
export async function GET() {
  return Response.json({ signedIn: !!(await getCtx()) }, { headers: { 'cache-control': 'no-store' } });
}
