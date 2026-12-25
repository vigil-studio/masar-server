import { clientIp } from '@/lib/ip';
import { checkLogin, deviceToken, normalizePhone } from '@/lib/auth';
import { body, issueToken, preflight, publicRoute } from '@/server/api/http';

/** الدخول عبر API: يعيد رمز Bearer (8 ساعات) ورمز «جهاز معروف» تحفظه الواجهة محليًا. */
export const POST = publicRoute(async ({ req }) => {
  const b = await body<{ phone?: unknown; password?: unknown }>(req, 4096);
  const ip = clientIp(req.headers.get('x-forwarded-for'));
  const str = (v: unknown) => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '');
  const u = await checkLogin(str(b.phone), str(b.password), ip, req.headers.get('x-masar-device'));
  return { token: await issueToken(u.id, u.sessionVersion), device: deviceToken(normalizePhone(u.phone) ?? u.phone), mustChangePassword: u.mustChangePassword, expiresIn: 8 * 3600 };
});
export const OPTIONS = (req: Request) => preflight(req);
