import { authedRoute, preflight } from '@/server/api/http';
import { vehicles } from '@/server/api/data';
export const GET = authedRoute((ctx, { url }) => vehicles(ctx, url));
export const OPTIONS = (req: Request) => preflight(req);
