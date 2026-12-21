import { authedRoute, preflight } from '@/server/api/http';
import { dashboard } from '@/server/api/data';
export const GET = authedRoute((ctx, { url }) => dashboard(ctx, url));
export const OPTIONS = (req: Request) => preflight(req);
