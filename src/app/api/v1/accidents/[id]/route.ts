import { authedRoute, intParam, preflight } from '@/server/api/http';
import { accident } from '@/server/api/fleet';
export const GET = authedRoute((ctx, { params }) => accident(ctx, intParam(params.id)));
export const OPTIONS = (req: Request) => preflight(req);
