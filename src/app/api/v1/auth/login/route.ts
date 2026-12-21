import { checkLogin, deviceToken, normalizePhone } from '@/lib/auth';
import { body, issueToken, preflight, publicRoute } from '@/server/api/http';

/** الدخول عبر API: يعيد رمز Bearer (8 ساعات) ورمز «جهاز معروف» تحفظه الواجهة محليًا. */
export const POST = publicRoute(async ({ req }) => {
  const b = await body<{ phone?: unknown; password?: unknown }>(req);
  const ip = process.env.TRUST_PROXY === 'true' ? (req.headers.get('x-forwarded-for')?.split(',').pop()?.trim() || null) : null;
  const u = await checkLogin(String(b.phone ?? ''), String(b.password ?? ''), ip, req.headers.get('x-masar-device'));
  return { token: await issueToken(u.id, u.sessionVersion), device: deviceToken(normalizePhone(u.phone) ?? u.phone), mustChangePassword: u.mustChangePassword, expiresIn: 8 * 3600 };
});
export const OPTIONS = (req: Request) => preflight(req);
