import { NextResponse, type NextRequest } from 'next/server';
import { getCtx } from '@/lib/current';
import { buildTemplate } from '@/server/orders';

export async function GET(req: NextRequest) {
  const ctx = await getCtx();
  if (!ctx || ctx.user.mustChangePassword) return new NextResponse('Unauthorized', { status: 401 });
  if (!ctx.perms.has('orders.import')) return new NextResponse('Forbidden', { status: 403 });
  const format = req.nextUrl.searchParams.get('format') === 'xlsx' ? 'xlsx' : 'csv';
  const example = req.nextUrl.searchParams.get('example') === '1';
  const buf = await buildTemplate(format, example);
  const name = `masar-orders-template${example ? '-example' : ''}.${format}`;
  return new NextResponse(new Uint8Array(buf), {
    headers: {
      'Content-Type': format === 'xlsx' ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' : 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="${name}"`,
      'Cache-Control': 'no-store',
    },
  });
}
