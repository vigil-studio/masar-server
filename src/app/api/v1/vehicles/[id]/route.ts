import { authedRoute, intParam, preflight } from '@/server/api/http';
import { vehicle } from '@/server/api/data';
export const GET = authedRoute((ctx, { params, url }) => vehicle(ctx, intParam(params.id), url));
export const OPTIONS = (req: Request) => preflight(req);
