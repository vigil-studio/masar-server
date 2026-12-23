import { authedRoute, intParam, preflight } from '@/server/api/http';
import { attachmentResponse } from '@/server/files';
export const GET = authedRoute((ctx, { params }) => attachmentResponse(ctx, intParam(params.id)));
export const OPTIONS = (req: Request) => preflight(req);
