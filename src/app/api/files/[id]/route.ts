import { getCtx } from '@/lib/current';
import { attachmentResponse } from '@/server/files';
import { DomainError } from '@/lib/errors';

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  if (!ctx || ctx.user.mustChangePassword) return new Response('Unauthorized', { status: 401 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return new Response('Not found', { status: 404 });
  try {
    return await attachmentResponse(ctx, id);
  } catch (e) {
    const code = e instanceof DomainError ? e.code : 'ERR';
    return new Response(code === 'FORBIDDEN' ? 'Forbidden' : 'Not found', { status: code === 'FORBIDDEN' ? 403 : 404 });
  }
}
