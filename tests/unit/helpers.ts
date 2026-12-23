import { samplePdf } from '@/server/sample-files';
import { assignVehicle, confirmPickup } from '@/server/custody';
import type { ExpenseInput } from '@/server/expenses';
import { todayRiyadh } from '@/lib/time';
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

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
export const pngFile = (name = 'photo.png', size = 0) => new File([new Uint8Array(size > PNG.length ? Buffer.concat([PNG, Buffer.alloc(size - PNG.length)]) : PNG)], name, { type: 'image/png' });
export const pdfFile = (name = 'doc.pdf') => new File([new Uint8Array(samplePdf(['unit test']))], name, { type: 'application/pdf' });
/** سيارة بعهدة مندوب مؤكدة الاستلام */
export async function inCustody() {
  const o = await ops(), v = await freshVehicle(), d = await freshDriver();
  const c = await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id });
  await confirmPickup(d.ctx, c.id, { odometer: 1000, fuel: 50, notes: '' });
  // نبدأ العهدة قبل ساعتين حتى يقع «وقت الحادث» داخلها
  await prisma.custody.update({ where: { id: c.id }, data: { startAt: new Date(Date.now() - 2 * 3600_000) } });
  return { v, d, custodyId: c.id };
}
export const spend = async (o: Partial<ExpenseInput> & { vehicleId: number; total: number }): Promise<ExpenseInput> => {
  const day = todayRiyadh(), { total, ...rest } = o;
  return { categoryId: (await category('towing')).id, description: 'مصروف اختبار', docDate: day, serviceStart: day, serviceEnd: day, amount: total, vatMode: 'INCLUSIVE', vatRateBp: 1500, hasDocument: false, docException: 'اختبار', source: 'MANUAL', ...rest } as ExpenseInput;
};
