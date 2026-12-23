import { NextResponse, type NextRequest } from 'next/server';
import { getCtx } from '@/lib/current';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { parsePeriod } from '@/lib/time';
import { fmtTime, type Locale } from '@/lib/i18n';
import { REPORT_TYPES, buildReport, canRunReport, type ReportType } from '@/server/reports';
import { reportToXlsx, reportHtml, htmlToPdf } from '@/server/exporters';

export const runtime = 'nodejs';

export async function GET(req: NextRequest) {
  const ctx = await getCtx();
  if (!ctx || ctx.user.mustChangePassword) return new NextResponse('Unauthorized', { status: 401 });
  const sp = req.nextUrl.searchParams;
  const type = sp.get('type') as ReportType;
  const format = sp.get('format') === 'pdf' ? 'pdf' : 'xlsx';
  if (format === 'pdf' && process.env.PDF_EXPORT === 'off') return new NextResponse('PDF export is not available in this demo. Export Excel instead.', { status: 404 });
  if (!REPORT_TYPES.includes(type)) return new NextResponse('Bad request', { status: 400 });
  if (!ctx.perms.has('reports.export') || !canRunReport(ctx, type)) return new NextResponse('Forbidden', { status: 403 });
  const locale: Locale = sp.get('lang') === 'en' ? 'en' : sp.get('lang') === 'ar' ? 'ar' : ((req.cookies.get('masar_lang')?.value === 'en' ? 'en' : 'ar') as Locale);
  const { from, to } = parsePeriod({ from: sp.get('from') ?? undefined, to: sp.get('to') ?? undefined });
  const vehicleIds = (sp.get('vehicles') ?? '').split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0);
  const status = sp.get('status') || undefined, docType = sp.get('docType') || undefined;
  const r = await buildReport(ctx, type, from, to, locale, { vehicleIds: vehicleIds.length ? vehicleIds : undefined, status, docType });
  const company = await prisma.company.findUnique({ where: { id: ctx.user.companyId } });
  const meta = { company: company?.name ?? '', by: ctx.user.name, at: fmtTime(new Date(), locale), isDemo: company?.isDemo ?? false };
  await prisma.$transaction((tx) => audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'report.export', entity: 'Report', after: { type, format, from, to, vehicles: vehicleIds, status, docType, locale } }));
  const name = r.asOf ? `masar-${type}-${r.asOf}.${format}` : `masar-${type}-${from}_${to}.${format}`;
  if (format === 'xlsx') {
    const buf = await reportToXlsx(r, locale, meta);
    return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } });
  }
  try {
    const buf = await htmlToPdf(reportHtml(r, locale, meta));
    return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } });
  } catch (e) {
    console.error('[pdf]', e instanceof Error ? e.message : e);
    return new NextResponse(locale === 'ar' ? 'تعذّر إنشاء PDF: لم يُعثر على متصفح Edge أو Chrome على الجهاز. صدّر Excel أو ثبّت Edge.' : 'PDF failed: no Edge or Chrome browser found on this machine. Export Excel or install Edge.', { status: 503, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
  }
}
