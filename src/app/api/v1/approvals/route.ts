import { authedRoute, preflight } from '@/server/api/http';
import { approvals } from '@/server/api/data';
export const GET = authedRoute((ctx) => approvals(ctx));
export const OPTIONS = (req: Request) => preflight(req);
