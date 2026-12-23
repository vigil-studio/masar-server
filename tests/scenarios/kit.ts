import { expect } from 'vitest';
import { prisma } from '@/lib/db';
import { DomainError } from '@/lib/errors';
import { computeCosts } from '@/server/costs';
import { createExpense, decideExpense, type ExpenseInput } from '@/server/expenses';
import { createIssue } from '@/server/issues';
import { commitImport, previewImport } from '@/server/orders';
import { saveContract, saveOffice } from '@/server/contracts';
import { addDays, dayStart, todayRiyadh } from '@/lib/time';
import { freshDriver, freshVehicle, ops, owner, spend } from '../unit/helpers';

export * from '../unit/helpers';
export const TODAY = todayRiyadh();
export const back = (n: number) => addDays(TODAY, -n);
export const at = (day: string, h: number) => new Date(dayStart(day).getTime() + h * 3600_000);
export const cid = async () => (await owner()).user.companyId;
let n = 0;
export const uid = (p = 'S') => `${p}${Date.now().toString(36)}${++n}`;

/** رفض مقصود: رسالة مفهومة بالعربية والإنجليزية، لا خطأ برمجي. ويمكن تحديد الرمز أو جزء من الرسالة. */
export async function no(p: Promise<unknown> | (() => unknown), want?: string | RegExp) {
  let e: unknown;
  try { await (typeof p === 'function' ? p() : p); } catch (x) { e = x; }
  if (!e) throw new Error('كان يجب أن يُرفض');
  if (!(e instanceof DomainError)) throw new Error(`خطأ برمجي بدل رفض واضح: ${(e as Error).message}`);
  expect(e.ar.length).toBeGreaterThan(5); expect(e.en.length).toBeGreaterThan(5);
  if (typeof want === 'string') expect(e.code).toBe(want); else if (want) expect(e.ar).toMatch(want);
  return e;
}
/** مصروف سجّله التشغيل واعتمده المالك */
export async function paid(o: Partial<ExpenseInput> & { vehicleId: number; total: number }) {
  const e = await createExpense(await ops(), await spend(o));
  await decideExpense(await owner(), e.id, true);
  return e;
}
export async function cost(vehicleId: number, from: string, to: string, now?: Date) {
  return (await computeCosts(await cid(), from, to, [vehicleId], now)).get(vehicleId)!;
}
export const stage = async (kind: string) => (await prisma.issueStage.findFirstOrThrow({ where: { companyId: await cid(), kind, archived: false }, orderBy: { order: 'asc' } })).id;
export async function issueOn(vehicleId?: number) {
  const id = vehicleId ?? (await freshVehicle()).id;
  return createIssue(await ops(), { vehicleId: id, type: 'BREAKDOWN', description: 'عطل للاختبار' });
}
/** عهدة مسجلة بين يومين، أو قائمة إذا لم تُحدد النهاية */
export async function span(vehicleId: number, driverId: number, start: Date, end: Date | null = null) {
  return prisma.custody.create({ data: { vehicleId, driverId, status: end ? 'CLOSED' : 'ACTIVE', assignedById: (await ops()).user.id, startAt: start, endAt: end } });
}
export async function pair(start: Date, end: Date | null = null) {
  const v = await freshVehicle(), d = await freshDriver();
  await span(v.id, d.user.id, start, end);
  return { v, d, code: d.user.driverCode! };
}
export const HEAD = 'row_type,order_id,order_datetime,date,driver_code,orders_count';
export const csv = (...rows: string[]) => Buffer.from([HEAD, ...rows].join('\n'));
export async function load(from: string, to: string, rows: string[], sourceName = uid('مصدر'), accept = true) {
  const o = await ops();
  const id = await previewImport(o, { sourceName, periodStart: from, periodEnd: to, fileName: 'x.csv', buf: csv(...rows) });
  await commitImport(o, id, accept);
  return id;
}
export async function contract(vehicleIds: number[], o: Partial<Parameters<typeof saveContract>[1]> = {}) {
  const w = await owner();
  let office = await prisma.rentalOffice.findFirst({ where: { companyId: w.user.companyId } });
  if (!office) { await saveOffice(w, { name: 'مكتب اختبار' }); office = await prisma.rentalOffice.findFirstOrThrow({ where: { companyId: w.user.companyId } }); }
  return saveContract(w, { officeId: office.id, number: uid('C-'), startDate: '2025-01-01', endDate: '2025-12-31', pricingBasis: 'MONTHLY', vehicles: vehicleIds.map((vehicleId) => ({ vehicleId, rentAmount: 90000 })), services: [], ...o });
}
/** توزيع يدوي مستقل عن كود المنصة: يومًا بيوم، والهللات الباقية لأول الأيام */
export function byHand(total: number, start: string, end: string, from: string, to: string) {
  const days: string[] = [];
  for (let d = Date.parse(start); d <= Date.parse(end); d += 86400_000) days.push(new Date(d).toISOString().slice(0, 10));
  let sum = 0;
  days.forEach((d, i) => { if (d >= from && d <= to) sum += Math.floor(total / days.length) + (i < total % days.length ? 1 : 0); });
  return sum;
}
