import { authedRoute, preflight } from '@/server/api/http';
import { me } from '@/server/api/data';
export const GET = authedRoute((ctx) => me(ctx), { allowMustChange: true });
export const OPTIONS = (req: Request) => preflight(req);
