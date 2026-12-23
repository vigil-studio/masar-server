import { NextResponse, type NextRequest } from 'next/server';
import { getCtx } from '@/lib/current';
import { isSetupKind, setupKinds, setupTemplate } from '@/server/setup-import';

export async function GET(req: NextRequest) {
  const ctx = await getCtx(), q = req.nextUrl.searchParams, kind = q.get('kind');
  if (!ctx || ctx.user.mustChangePassword) return new NextResponse('Unauthorized', { status: 401 });
  if (!isSetupKind(kind)) return new NextResponse('Not found', { status: 404 });
  if (!setupKinds(ctx).includes(kind)) return new NextResponse('Forbidden', { status: 403 });
  const format = q.get('format') === 'csv' ? 'csv' : 'xlsx', example = q.get('example') === '1';
  return new NextResponse(new Uint8Array(await setupTemplate(kind, format, example)), {
    headers: {
      'Content-Type': format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="masar-${kind.toLowerCase()}${example ? '-example' : ''}.${format}"`,
      'Cache-Control': 'no-store',
    },
  });
}
