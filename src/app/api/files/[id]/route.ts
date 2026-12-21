import { getCtx } from '@/lib/current';
import { readAttachment } from '@/server/files';
import { DomainError } from '@/lib/errors';

export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await getCtx();
  if (!ctx || ctx.user.mustChangePassword) return new Response('Unauthorized', { status: 401 });
  const id = Number((await params).id);
  if (!Number.isInteger(id)) return new Response('Not found', { status: 404 });
  try {
    const { a, buf } = await readAttachment(ctx, id);
    return new Response(new Uint8Array(buf), {
      headers: {
        'Content-Type': a.mime,
        'Content-Length': String(buf.length),
        'Content-Disposition': `inline; filename*=UTF-8''${encodeURIComponent(a.fileName)}`,
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox",
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (e) {
    const code = e instanceof DomainError ? e.code : 'ERR';
    return new Response(code === 'FORBIDDEN' ? 'Forbidden' : 'Not found', { status: code === 'FORBIDDEN' ? 403 : 404 });
  }
}
