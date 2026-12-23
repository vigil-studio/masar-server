import { prisma } from '@/lib/db';
import { fmtDay } from '@/lib/i18n';
import { computeAlerts } from '@/server/alerts';
import { documentCounts } from '@/server/documents';
import type { getT } from '@/lib/i18n';

type Ctx = { kind: string; perms: Set<string>; user: { companyId: number } };
type TT = Awaited<ReturnType<typeof getT>>['t'];
export type Task = { sev: 'high' | 'mid'; kind: 'approve' | 'return' | 'issues' | 'accidents' | 'documents' | 'conflict' | 'contract' | 'km' | 'odometer' | 'unusable'; text: string; meta?: string; act: string; href: string };

/** نص الخادم قد يحوي تواريخ ISO: نعرضها مقروءة حتى لا تنكسر في اتجاه النص */
const prose = (s: string, locale: 'ar' | 'en') => s.replace(/\(?(\d{4}-\d{2}-\d{2})\)?/g, (_m, d: string) => fmtDay(d, locale));

/** معدود عربي سليم: واحد، اثنان، 3–10 جمع، وما فوقها مفرد منصوب */
const countAr = (n: number, one: string, two: string, few: string, many: string) => (n === 1 ? one : n === 2 ? two : `${n.toLocaleString('en-US')} ${n % 100 >= 3 && n % 100 <= 10 ? few : many}`);
const countEn = (n: number, noun: string) => `${n.toLocaleString('en-US')} ${noun}${n === 1 ? '' : 's'}`;

/** ما يحتاج إجراء، مرتبًا بالأهمية: الاعتماد، طلبات التسليم، البلاغات، ثم تنبيهات العقود والعداد */
export async function loadTasks(ctx: Ctx, t: TT, locale: 'ar' | 'en'): Promise<Task[]> {
  const cid = ctx.user.companyId;
  const N = new Intl.NumberFormat(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US');
  const out: Task[] = [];
  const [nExp, nEst, nSet] = await Promise.all([
    prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } }),
    prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } }),
    prisma.settlement.count({ where: { companyId: cid, status: 'PENDING' } }),
  ]);
  const pending = nExp + nEst + nSet;
  const parts = [
    nExp && t(countAr(nExp, 'مصروف واحد', 'مصروفان', 'مصاريف', 'مصروفًا'), countEn(nExp, 'expense')),
    nEst && t(countAr(nEst, 'تقدير إصلاح واحد', 'تقديرا إصلاح', 'تقديرات إصلاح', 'تقدير إصلاح'), countEn(nEst, 'repair estimate')),
    nSet && t(countAr(nSet, 'تسوية واحدة', 'تسويتان', 'تسويات', 'تسوية'), countEn(nSet, 'settlement')),
  ].filter(Boolean);
  if (pending && (ctx.kind === 'OWNER' || ctx.perms.has('costs.view')))
    out.push({ sev: 'high', kind: 'approve', href: ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING', act: ctx.kind === 'OWNER' ? t('مراجعة', 'Review') : t('عرض', 'View'),
      text: ctx.kind === 'OWNER' ? t(`${N.format(pending)} بانتظار اعتمادك`, `${pending} awaiting your approval`) : t(`${N.format(pending)} بانتظار اعتماد المالك`, `${pending} awaiting owner approval`),
      meta: parts.join(t('، ', ', ')) });
  if (ctx.perms.has('custody.manage')) {
    const rs = await prisma.custody.findMany({ where: { status: 'RETURN_REQUESTED', vehicle: { companyId: cid } }, include: { vehicle: true, driver: true }, orderBy: { returnRequestedAt: 'asc' } });
    if (rs.length) out.push({ sev: 'high', kind: 'return', href: '/custody', act: t('اعتماد التسليم', 'Approve return'),
      text: rs.length === 1 ? t(`طلب تسليم من ${rs[0].driver.name}`, `Return requested by ${rs[0].driver.name}`) : t(`${N.format(rs.length)} طلبات تسليم بانتظار الاعتماد`, `${rs.length} vehicle returns waiting`),
      meta: rs.slice(0, 3).map((r) => t(`السيارة ${r.vehicle.code}`, `Vehicle ${r.vehicle.code}`)).join(t('، ', ', ')) });
  }
  if (ctx.perms.has('issues.view') || ctx.perms.has('issues.manage')) {
    const open = await prisma.issue.count({ where: { companyId: cid, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
    if (open) out.push({ sev: 'mid', kind: 'issues', href: '/issues', act: t('عرض البلاغات', 'View issues'), text: t(`${countAr(open, 'بلاغ مفتوح', 'بلاغان مفتوحان', 'بلاغات مفتوحة', 'بلاغًا مفتوحًا')} قيد المتابعة`, `${countEn(open, 'open issue')} in progress`) });
  }
  if (ctx.perms.has('accidents.view')) {
    const [fresh, open] = await Promise.all([
      prisma.accident.count({ where: { companyId: cid, status: 'NEW' } }),
      prisma.accident.count({ where: { companyId: cid, status: { not: 'CLOSED' } } }),
    ]);
    if (open) out.push({ sev: fresh ? 'high' : 'mid', kind: 'accidents', href: '/accidents', act: t('عرض الحوادث', 'View accidents'),
      text: fresh ? t(`${countAr(fresh, 'حادث جديد', 'حادثان جديدان', 'حوادث جديدة', 'حادثًا جديدًا')} بانتظار المراجعة`, `${countEn(fresh, 'new accident')} awaiting review`) : t(`${countAr(open, 'حادث مفتوح', 'حادثان مفتوحان', 'حوادث مفتوحة', 'حادثًا مفتوحًا')} قيد المتابعة`, `${countEn(open, 'open accident')} in follow-up`) });
  }
  if (ctx.perms.has('documents.view')) {
    const d = await documentCounts(cid);
    if (d.EXPIRED) out.push({ sev: 'high', kind: 'documents', href: '/documents?status=EXPIRED', act: t('عرض الوثائق', 'View documents'), text: t(`${countAr(d.EXPIRED, 'وثيقة منتهية', 'وثيقتان منتهيتان', 'وثائق منتهية', 'وثيقة منتهية')} حسب التاريخ المسجّل`, `${countEn(d.EXPIRED, 'document')} expired by the recorded date`) });
    if (d.EXPIRING) out.push({ sev: 'mid', kind: 'documents', href: '/documents?status=EXPIRING', act: t('عرض الوثائق', 'View documents'), text: t(`${countAr(d.EXPIRING, 'وثيقة قريبة الانتهاء', 'وثيقتان قريبتا الانتهاء', 'وثائق قريبة الانتهاء', 'وثيقة قريبة الانتهاء')}`, `${countEn(d.EXPIRING, 'document')} expiring soon`) });
  }
  if (ctx.kind === 'OWNER') {
    const n = await prisma.fuelTransaction.count({ where: { companyId: cid, conflictState: 'OPEN' } });
    if (n) out.push({ sev: 'mid', kind: 'conflict', href: '/integrations#conflicts', act: t('مراجعة', 'Review'), text: t('تعارض محتمل بين مزوّدي الوقود', 'Possible conflict between fuel providers') });
  }
  const kinds = { CONTRACT_END: 'contract', KM_LIMIT: 'km', ODOMETER_STALE: 'odometer', UNUSABLE: 'unusable' } as const;
  const codes = new Map((await prisma.vehicle.findMany({ where: { companyId: cid }, select: { id: true, code: true } })).map((v) => [v.id, v.code]));
  const acts = { CONTRACT_END: t('عرض العقد', 'View contract'), KM_LIMIT: t('عرض العقد', 'View contract'), ODOMETER_STALE: t('فتح السيارة', 'Open vehicle'), UNUSABLE: t('عرض البلاغ', 'View issue') } as const;
  for (const a of await computeAlerts(cid)) {
    const href = a.vehicleId && a.kind !== 'UNUSABLE' ? `/vehicles/${a.vehicleId}?tab=${a.kind === 'KM_LIMIT' ? 'contract' : 'overview'}` : a.link;
    const text = prose(locale === 'ar' ? a.ar : a.en, locale);
    // تاريخ انتهاء العقد سياق، فينزل للسطر الثاني
    const m = a.kind === 'CONTRACT_END' ? /^(.*?(?:يوم|day\(s\)))\s+(.+)$/.exec(text) : null;
    const code = a.vehicleId ? codes.get(a.vehicleId) : undefined;
    out.push({ sev: a.severity, kind: kinds[a.kind], href, act: acts[a.kind], text: m ? m[1].replace('day(s)', 'days') : text.replace(/^(السيارة|Vehicle)\s+\S+?[:：]\s*/, ''),
      meta: m ? t(`تاريخ الانتهاء ${m[2]}`, `End date ${m[2]}`) : code ? t(`السيارة ${code}`, `Vehicle ${code}`) : undefined });
  }
  return out.sort((x, y) => (x.sev === 'high' ? 0 : 1) - (y.sev === 'high' ? 0 : 1));
}
