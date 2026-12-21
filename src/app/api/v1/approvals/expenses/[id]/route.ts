import { authedRoute, body, intParam, preflight } from '@/server/api/http';
import { decide } from '@/server/api/data';
/** الاعتماد يبقى قرار المالك في الخادم: decideExpense يفحص الدور، والواجهة لا تقرر شيئًا. */
export const POST = authedRoute(async (ctx, { req, params }) => decide(ctx, intParam(params.id), await body(req)));
export const OPTIONS = (req: Request) => preflight(req);
