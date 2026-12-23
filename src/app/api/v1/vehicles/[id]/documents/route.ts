import { authedRoute, intParam, preflight } from '@/server/api/http';
import { documentsOf } from '@/server/api/fleet';
export const GET = authedRoute((ctx, { params }) => documentsOf(ctx, intParam(params.id)));
export const OPTIONS = (req: Request) => preflight(req);
