import { authedRoute, preflight } from '@/server/api/http';
import { integrations } from '@/server/api/fleet';
export const GET = authedRoute((ctx) => integrations(ctx));
export const OPTIONS = (req: Request) => preflight(req);
