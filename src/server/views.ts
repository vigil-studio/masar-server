import { prisma } from '@/lib/db';
import type { Ctx } from '@/lib/auth';
import { requirePerm } from '@/lib/auth';

/** السيارات مع العهدة المفتوحة الحالية (إن وجدت) */
export async function vehiclesWithCustody(ctx: Ctx, opts: { includeArchived?: boolean } = {}) {
  requirePerm(ctx, 'vehicles.view');
  const vs = await prisma.vehicle.findMany({
    where: { companyId: ctx.user.companyId, ...(opts.includeArchived ? {} : { archived: false }) },
    include: {
      custodies: { where: { status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } }, include: { driver: true } },
      contractLinks: { include: { contract: true } },
    },
  });
  return vs
    .map((v) => ({ ...v, custody: v.custodies[0] ?? null }))
    .sort((a, b) => Number(a.code) - Number(b.code) || a.code.localeCompare(b.code));
}

export function fleetCounts(vs: { opStatus: string; custody: { status: string } | null }[]) {
  let working = 0, available = 0, stopped = 0, reserved = 0;
  for (const v of vs) {
    if (v.opStatus !== 'ACTIVE') stopped++;
    else if (v.custody?.status === 'ACTIVE' || v.custody?.status === 'RETURN_REQUESTED') working++;
    else if (v.custody?.status === 'PENDING_PICKUP') reserved++;
    else available++;
  }
  return { working, available, stopped, reserved, total: vs.length };
}

export function activeContractFor(links: { contract: { startDate: string; endDate: string; archived: boolean; id: number; number: string } }[], day: string) {
  return links.map((l) => l.contract).find((c) => !c.archived && c.startDate <= day && c.endDate >= day) ?? null;
}
