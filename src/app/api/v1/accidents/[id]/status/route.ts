import { authedRoute, intParam, preflight } from '@/server/api/http';
import { accidentStatus } from '@/server/api/fleet';
export const POST = authedRoute((ctx, { req, params }) => accidentStatus(ctx, intParam(params.id), req));
export const OPTIONS = (req: Request) => preflight(req);
