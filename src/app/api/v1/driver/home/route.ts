import { authedRoute, preflight } from '@/server/api/http';
import { driverHome } from '@/server/api/data';
export const GET = authedRoute((ctx) => driverHome(ctx));
export const OPTIONS = (req: Request) => preflight(req);
