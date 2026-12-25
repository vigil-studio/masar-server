import { NextResponse, type NextRequest } from 'next/server';
import { getCtx } from '@/lib/current';
import type { Ctx } from '@/lib/auth';
import { DomainError } from '@/lib/errors';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { parsePeriod } from '@/lib/time';
import { fmtTime, type Locale } from '@/lib/i18n';
import { REPORT_TYPES, buildReport, canRunReport, type ReportType } from '@/server/reports';
import { reportToXlsx, reportHtml, htmlToPdf, PdfBrowserError } from '@/server/exporters';

export const runtime = 'nodejs';

/**
 * التصدير يبني الملف كله في الذاكرة، وPDF يشغّل متصفحًا. لذلك يمر تصدير واحد في اللحظة والبقية تنتظر دورها،
 * وما زاد عن طابور قصير يُرفض برسالة واضحة بدل أن تتراكم الطلبات وتستنزف الذاكرة.
 */
const QUEUE_MAX = 4;
let tail: Promise<unknown> = Promise.resolve(), waiting = 0;
function oneAtATime<T>(fn: () => Promise<T>): Promise<T> | null {
  if (waiting >= QUEUE_MAX) return null;
  waiting++;
  const job = tail.then(fn).finally(() => { waiting--; });
  tail = job.catch(() => {});
  return job;
}
const text = (msg: string, status: number) => new NextResponse(msg, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' } });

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
  const vehicleIds = (sp.get('vehicles') ?? '').slice(0, 20000).split(',').map(Number).filter((n) => Number.isInteger(n) && n > 0 && n <= 2147483647);
  const status = sp.get('status') || undefined, docType = sp.get('docType') || undefined;
  const job = oneAtATime(() => build(ctx, { type, format, from, to, locale, vehicleIds, status, docType }));
  if (!job) return text(locale === 'ar' ? 'تصديرات كثيرة تعمل الآن. حاول بعد لحظات.' : 'Several exports are running. Try again in a moment.', 429);
  try {
    return await job;
  } catch (e) {
    if (e instanceof DomainError) return text(locale === 'ar' ? e.ar : e.en, e.code === 'TOO_MANY_ROWS' ? 413 : 400);
    throw e;
  }
}

async function build(ctx: Ctx, o: { type: ReportType; format: 'pdf' | 'xlsx'; from: string; to: string; locale: Locale; vehicleIds: number[]; status?: string; docType?: string }) {
  const { type, format, from, to, locale, vehicleIds, status, docType } = o;
  const r = await buildReport(ctx, type, from, to, locale, { vehicleIds: vehicleIds.length ? vehicleIds : undefined, status, docType });
  const company = await prisma.company.findUnique({ where: { id: ctx.user.companyId } });
  const meta = { company: company?.name ?? '', by: ctx.user.name, at: fmtTime(new Date(), locale), isDemo: company?.isDemo ?? false };
  // يُسجَّل التصدير بعد أن يجهز الملف، فالسجل لا يذكر ملفًا لم يصل
  const log = () => prisma.$transaction((tx) => audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'report.export', entity: 'Report', after: { type, format, from, to, vehicles: vehicleIds, status, docType, locale } }));
  const name = r.asOf ? `masar-${type}-${r.asOf}.${format}` : `masar-${type}-${from}_${to}.${format}`;
  if (format === 'xlsx') {
    const buf = await reportToXlsx(r, locale, meta);
    await log();
    return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } });
  }
  try {
    const buf = await htmlToPdf(reportHtml(r, locale, meta));
    await log();
    return new NextResponse(new Uint8Array(buf), { headers: { 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="${name}"`, 'Cache-Control': 'no-store' } });
  } catch (e) {
    const none = e instanceof PdfBrowserError;
    console.error('[pdf]', none ? e.causes.join(' | ') : e instanceof Error ? e.message : e);
    return none
      ? text(locale === 'ar' ? 'تعذّر إنشاء PDF: لم يُعثر على متصفح Edge أو Chrome على الخادم. صدّر Excel أو ثبّت Edge.' : 'PDF failed: no Edge or Chrome browser found on the server. Export Excel or install Edge.', 503)
      : text(locale === 'ar' ? 'تعذّر إنشاء PDF لهذا التقرير. قلّل الفترة أو صدّر Excel.' : 'Could not create the PDF for this report. Shorten the period or export Excel.', 500);
  }
}
