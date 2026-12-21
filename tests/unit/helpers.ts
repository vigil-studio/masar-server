import { prisma } from '@/lib/db';
import { loadCtx, type Ctx } from '@/lib/auth';

export async function ctxByPhone(phone: string): Promise<Ctx> {
  const u = await prisma.user.findUniqueOrThrow({ where: { phone } });
  const c = await loadCtx(u.id);
  if (!c) throw new Error('no ctx');
  return c;
}
export const owner = () => ctxByPhone('0500000001');
export const ops = () => ctxByPhone('0500000002');
export const driver = (code: string) => prisma.user.findFirstOrThrow({ where: { driverCode: code } }).then((u) => ctxByPhone(u.phone));
export const vehicle = (code: string) => prisma.vehicle.findFirstOrThrow({ where: { code } });
export const category = (key: string) => prisma.expenseCategory.findFirstOrThrow({ where: { key } });

let n = 0;
/** سيارة جديدة معزولة لكل اختبار حتى لا تتداخل الاختبارات */
export async function freshVehicle(opStatus = 'ACTIVE') {
  n++;
  const company = await prisma.company.findFirstOrThrow();
  return prisma.vehicle.create({ data: { companyId: company.id, code: `T${Date.now() % 100000}${n}`, plate: `TST ${Date.now() % 10000}${n}`, make: 'Test', model: 'T', year: 2024, ownership: 'RENTED', opStatus } });
}
/** مندوب جديد بلا عهدة */
export async function freshDriver() {
  n++;
  const role = await prisma.role.findFirstOrThrow({ where: { kind: 'DRIVER' } });
  const code = `T-${(Date.now() % 100000) + n}`;
  const u = await prisma.user.create({ data: { companyId: role.companyId, roleId: role.id, name: `اختبار ${code}`, phone: `059${String(Date.now() + n).slice(-7)}`, driverCode: code, passwordHash: 'x' } });
  return { user: u, ctx: (await loadCtx(u.id))! };
}
export async function expectDomain(p: Promise<unknown>, code?: string) {
  try { await p; } catch (e: any) { if (code && e.code !== code) throw new Error(`expected ${code}, got ${e.code} ${e.message}`); return e; }
  throw new Error('expected rejection');
}
