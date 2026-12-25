import { preflight, publicRoute, revokeToken } from '@/server/api/http';

/** الخروج عبر API: يلغي الرمز المرسل في الخادم. رمز غير صالح يرجع 401 كغيره. */
export const POST = publicRoute(async ({ req }) => {
  await revokeToken(req);
  return { ok: true };
});
export const OPTIONS = (req: Request) => preflight(req);
