import { authedRoute, preflight } from '@/server/api/http';
import { accidents, newAccident } from '@/server/api/fleet';
export const GET = authedRoute((ctx, { url }) => accidents(ctx, url));
export const POST = authedRoute((ctx, { req }) => newAccident(ctx, req), { multipart: true });
export const OPTIONS = (req: Request) => preflight(req);
