import { authedRoute, preflight } from '@/server/api/http';
import { documents, newDocument } from '@/server/api/fleet';
export const GET = authedRoute((ctx, { url }) => documents(ctx, url));
export const POST = authedRoute((ctx, { req }) => newDocument(ctx, req), { multipart: true });
export const OPTIONS = (req: Request) => preflight(req);
