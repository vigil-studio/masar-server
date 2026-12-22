import { prisma } from '@/lib/db';
import { fmtDay } from '@/lib/i18n';
import { computeAlerts } from '@/server/alerts';
import type { getT } from '@/lib/i18n';

type Ctx = { kind: string; perms: Set<string>; user: { companyId: number } };
type TT = Awaited<ReturnType<typeof getT>>['t'];
export type Task = { sev: 'high' | 'mid'; kind: 'approve' | 'return' | 'issues' | 'contract' | 'km' | 'odometer' | 'unusable'; text: string; href: string };

/** نص الخادم قد يحوي تواريخ ISO: نعرضها مقروءة حتى لا تنكسر في اتجاه النص */
const prose = (s: string, locale: 'ar' | 'en') => s.replace(/\(?(\d{4}-\d{2}-\d{2})\)?/g, (_m, d: string) => fmtDay(d, locale));

/** ما يحتاج إجراء، مرتبًا بالأهمية: الاعتماد، طلبات التسليم، البلاغات، ثم تنبيهات العقود والعداد */
export async function loadTasks(ctx: Ctx, t: TT, locale: 'ar' | 'en'): Promise<Task[]> {
  const cid = ctx.user.companyId;
  const N = new Intl.NumberFormat(locale === 'ar' ? 'ar-SA-u-nu-latn' : 'en-US');
  const out: Task[] = [];
  const pending =
    (await prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } })) +
    (await prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } })) +
    (await prisma.settlement.count({ where: { companyId: cid, status: 'PENDING' } }));
  if (pending && (ctx.kind === 'OWNER' || ctx.perms.has('costs.view')))
    out.push({ sev: 'high', kind: 'approve', href: ctx.kind === 'OWNER' ? '/approvals' : '/expenses?status=PENDING', text: ctx.kind === 'OWNER' ? t(`${N.format(pending)} بانتظار اعتمادك`, `${pending} awaiting your approval`) : t(`${N.format(pending)} بانتظار اعتماد المالك`, `${pending} awaiting owner approval`) });
  if (ctx.perms.has('custody.manage')) {
    const returns = await prisma.custody.count({ where: { status: 'RETURN_REQUESTED', vehicle: { companyId: cid } } });
    if (returns) out.push({ sev: 'high', kind: 'return', href: '/custody', text: t(`${N.format(returns)} طلب تسليم سيارة بانتظار الاعتماد`, `${returns} vehicle return request(s) waiting`) });
  }
  if (ctx.perms.has('issues.view') || ctx.perms.has('issues.manage')) {
    const open = await prisma.issue.count({ where: { companyId: cid, stage: { kind: { in: ['OPEN', 'WORKING'] } } } });
    if (open) out.push({ sev: 'mid', kind: 'issues', href: '/issues', text: t(`${N.format(open)} بلاغ مفتوح قيد المتابعة`, `${open} open issue(s) in progress`) });
  }
  const kinds = { CONTRACT_END: 'contract', KM_LIMIT: 'km', ODOMETER_STALE: 'odometer', UNUSABLE: 'unusable' } as const;
  for (const a of await computeAlerts(cid)) {
    const href = a.vehicleId && a.kind !== 'UNUSABLE' ? `/vehicles/${a.vehicleId}?tab=${a.kind === 'KM_LIMIT' ? 'contract' : 'overview'}` : a.link;
    out.push({ sev: a.severity, kind: kinds[a.kind], href, text: prose(locale === 'ar' ? a.ar : a.en, locale) });
  }
  return out.sort((x, y) => (x.sev === 'high' ? 0 : 1) - (y.sev === 'high' ? 0 : 1));
}
