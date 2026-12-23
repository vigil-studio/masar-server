import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { computeCosts } from '@/server/costs';
import { previewImport, commitImport, closeRejected } from '@/server/orders';
import { prepareRent } from '@/server/contracts';
import { createExpense, createSettlement, decideExpense, returnForReview, correctExpense } from '@/server/expenses';
import { inspectFiles, storeFiles } from '@/server/files';
import { saveRole } from '@/server/users';
import { loadCtx } from '@/lib/auth';
import { DEFAULT_OPS, parsePerms } from '@/lib/perms';
import { addDays, dayStart, todayRiyadh } from '@/lib/time';
import { owner, ops, category, freshVehicle, freshDriver, expectDomain, pdfFile, spend } from './helpers';

const at = (day: string, h: number) => new Date(dayStart(day).getTime() + h * 3600_000);
const HEAD = 'row_type,order_id,order_datetime,date,driver_code,orders_count';
const csv = (...rows: string[]) => Buffer.from([HEAD, ...rows].join('\n'));
/** سيارة ومندوب بعهدة تغطي الفترة */
async function pair(from: string, to: string | null = null) {
  const v = await freshVehicle(), d = await freshDriver(), o = await ops();
  await prisma.custody.create({ data: { vehicleId: v.id, driverId: d.user.id, status: to ? 'CLOSED' : 'ACTIVE', assignedById: o.user.id, startAt: at(from, 1), endAt: to ? at(to, 23) : null } });
  return { v, code: d.user.driverCode!, d };
}
const cost = async (vid: number, from: string, to: string, now?: Date) => {
  const v = await prisma.vehicle.findUniqueOrThrow({ where: { id: vid } });
  return (await computeCosts(v.companyId, from, to, [vid], now)).get(vid)!;
};
async function load(sourceName: string, from: string, to: string, buf: Buffer, accept = true) {
  const o = await ops();
  const id = await previewImport(o, { sourceName, periodStart: from, periodEnd: to, fileName: `${sourceName}.csv`, buf });
  await commitImport(o, id, accept);
  return prisma.orderImport.findUniqueOrThrow({ where: { id } });
}

describe('1) الصف المرفوض يؤثر على سيارته فقط', () => {
  // فترة قديمة لا تقارير أخرى فيها
  const F = '2025-03-01', T = '2025-03-03', days = [F, '2025-03-02', T];
  it('سيارة بريئة تبقى محسوبة، والمتأثرة ناقصة حتى يُستورد البديل', async () => {
    const a = await pair('2025-02-01', '2025-03-20'), b = await pair('2025-02-01', '2025-03-20');
    const S = 'عزل-1';
    await load(S, F, T, csv(...days.flatMap((d) => [`daily,,,${d},${a.code},10`, `daily,,,${d},${b.code},${d === T ? '-5' : '10'}`])));
    expect((await cost(a.v.id, F, T)).orders).toMatchObject({ status: 'OK', matched: 30, rejectedRows: 0 });
    const cb = await cost(b.v.id, F, T);
    expect(cb.orders).toMatchObject({ status: 'INCOMPLETE', matched: 20, rejectedRows: 1 });
    expect(cb.perOrder).toBeNull();
    // خارج يوم الصف المرفوض لا أثر حتى على السيارة نفسها
    expect((await cost(b.v.id, F, '2025-03-02')).orders.status).toBe('OK');
    await load(S, T, T, csv(`daily,,,${T},${b.code},7`));
    expect((await cost(b.v.id, F, T)).orders).toMatchObject({ status: 'OK', matched: 27, rejectedRows: 0 });
  });
  it('طلب مفرد بوقت غير مقروء: أثره على سيارات مندوبه في الفترة، ويسقط بوصول الطلب نفسه', async () => {
    const F2 = '2025-04-01', T2 = '2025-04-02', S = 'عزل-2';
    const a = await pair('2025-03-25', '2025-04-20'), b = await pair('2025-03-25', '2025-04-20');
    await load(S, F2, T2, csv(`single,R-1,2025-04-01 10:00,,${a.code},1`, `single,R-2,2025-04-01 10:00,,${b.code},1`, `single,R-3,بكرة,,${b.code},1`));
    expect((await cost(a.v.id, F2, T2)).orders.status).toBe('OK');
    expect((await cost(b.v.id, F2, T2)).orders.status).toBe('INCOMPLETE');
    await load(S, F2, T2, csv(`single,R-3,2025-04-02 09:00,,${b.code},1`));
    expect((await cost(b.v.id, F2, T2)).orders).toMatchObject({ status: 'OK', matched: 2 });
  });
  it('صف بلا مندوب معروف: لا يُحمّل على سيارة ويظهر ملاحظة، ثم يُنسب بعد تسجيل المندوب وإعادة الملف نفسه', async () => {
    const F3 = '2025-05-01', S = 'عزل-3', a = await pair('2025-04-25', '2025-05-20'), late = await pair('2025-04-25', '2025-05-20');
    const code = late.code;
    await prisma.user.update({ where: { id: late.d.user.id }, data: { driverCode: null } });
    const file = csv(`daily,,,${F3},${a.code},10`, `daily,,,${F3},${code},8`);
    const b1 = await load(S, F3, F3, file);
    const ca = await cost(a.v.id, F3, F3);
    expect(ca.orders.status).toBe('OK');
    expect(ca.orders.notes.some((n) => n.ar.includes(`#${b1.id}`))).toBe(true);
    await prisma.user.update({ where: { id: late.d.user.id }, data: { driverCode: code } });
    expect((await cost(late.v.id, F3, F3)).orders.status).toBe('INCOMPLETE');
    const b2 = await load(S, F3, F3, file);
    expect(b2).toMatchObject({ validRows: 1, conflictRows: 1, errorRows: 0 });
    expect((await cost(late.v.id, F3, F3)).orders).toMatchObject({ status: 'OK', matched: 8 });
    expect((await cost(a.v.id, F3, F3)).orders).toMatchObject({ matched: 10, notes: [] });
  });
  it('إجماليان مختلفان لليوم نفسه يُرفضان معًا، ولا يُجمع إجمالي فوق طلبات مفردة', async () => {
    const D = '2025-06-01', S = 'عزل-4', a = await pair('2025-05-25', '2025-06-20'), b = await pair('2025-05-25', '2025-06-20');
    const im = await load(S, D, D, csv(`daily,,,${D},${a.code},10`, `daily,,,${D},${a.code},12`, `single,Q-1,${D} 10:00,,${b.code},1`));
    expect(im).toMatchObject({ validRows: 1, errorRows: 2 });
    expect((await cost(a.v.id, D, D)).orders).toMatchObject({ status: 'INCOMPLETE', matched: 0 });
    const o = await ops();
    const id = await previewImport(o, { sourceName: S, periodStart: D, periodEnd: D, fileName: 'x.csv', buf: csv(`daily,,,${D},${b.code},9`) });
    expect(await prisma.orderImport.findUniqueOrThrow({ where: { id } })).toMatchObject({ validRows: 0, errorRows: 1 });
  });
  it('دفعة قديمة بلا بيانات المندوب: تبقى نقصًا حتى تُراجع وتُغلق بسبب، ثم يظهر ذلك ملاحظة', async () => {
    const D = '2025-07-01', S = 'عزل-5', a = await pair('2025-06-25', '2025-07-20');
    const im = await load(S, D, D, csv(`daily,,,${D},${a.code},10`, `daily,,,${D},,3`));
    await prisma.orderImport.update({ where: { id: im.id }, data: { errors: JSON.stringify({ errors: [{ row: 3, ar: 'قديم', en: 'old' }], conflicts: [] }) } });
    expect((await cost(a.v.id, D, D)).orders).toMatchObject({ status: 'INCOMPLETE', rejectedRows: 1 });
    await expectDomain(closeRejected(await ops(), im.id, ' '));
    await expectDomain(closeRejected((await freshDriver()).ctx, im.id, 'محاولة مندوب'), 'FORBIDDEN');
    await closeRejected(await ops(), im.id, 'روجعت مع المصدر');
    await expectDomain(closeRejected(await ops(), im.id, 'مرة ثانية'), 'CONFLICT');
    const c = await cost(a.v.id, D, D);
    expect(c.orders).toMatchObject({ status: 'OK', matched: 10 });
    expect(c.orders.notes[0].ar).toContain(`#${im.id}`);
  });
  it('صف بلا تاريخ لا يسقطه تقرير فترة أخرى، بل تقرير لاحق للفترة نفسها', async () => {
    const S = 'عزل-6', a = await pair('2025-01-25', '2025-02-28');
    await load(S, '2025-02-01', '2025-02-10', csv(`daily,,,2025-02-04,${a.code},10`, `daily,,,05/02/2025,${a.code},7`));
    await load(S, '2025-02-11', '2025-02-20', csv(`daily,,,2025-02-12,${a.code},10`));
    await load(S, '2025-02-21', '2025-02-23', csv(`daily,,,2025-02-21,${a.code},3`, `daily,,,2025-02-22,NOPE,1`));
    expect((await cost(a.v.id, '2025-02-01', '2025-02-23')).orders).toMatchObject({ status: 'INCOMPLETE', rejectedRows: 1 });
    await load(S, '2025-02-01', '2025-02-10', csv(`daily,,,2025-02-05,${a.code},7`));
    expect((await cost(a.v.id, '2025-02-01', '2025-02-23')).orders).toMatchObject({ status: 'OK', matched: 30 });
  });
  it('طلب رُفض لأنه خارج الفترة يسقط أثره حين يصل في تقرير فترته', async () => {
    const S = 'عزل-7', a = await pair('2025-01-01', '2025-01-24');
    await load(S, '2025-01-05', '2025-01-10', csv(`single,OUT-1,2025-01-10 10:00,,${a.code},1`, `single,OUT-2,2025-01-11 10:00,,${a.code},1`));
    await load(S, '2025-01-11', '2025-01-15', csv(`single,OUT-2,2025-01-11 10:00,,${a.code},1`));
    expect((await cost(a.v.id, '2025-01-05', '2025-01-15')).orders).toMatchObject({ status: 'OK', matched: 2 });
  });
});

describe('6) الفترة الجارية تُحسب حتى يوم معلوم', () => {
  const F = '2025-09-01', T = '2025-09-30', now = at('2025-09-12', 12);
  it('تُستخدم التكلفة والطلبات حتى آخر يوم مغطى، والشهر المنتهي الناقص يبقى ناقصًا', async () => {
    const a = await pair('2025-08-25', '2025-10-05'), ow = await owner(), o = await ops();
    const im = await load('جارٍ-1', F, '2025-09-10', csv(...Array.from({ length: 10 }, (_, k) => `daily,,,${addDays(F, k)},${a.code},10`)));
    await prisma.orderImport.update({ where: { id: im.id }, data: { createdAt: at('2025-09-11', 9) } });
    const e = await createExpense(o, { ...(await spend({ vehicleId: a.v.id, total: 30000 })), docDate: F, serviceStart: F, serviceEnd: T });
    await decideExpense(ow, e.id, true);
    const c = await cost(a.v.id, F, T, now);
    expect(c.net).toBe(30000);
    expect(c.orders).toMatchObject({ status: 'OK', through: '2025-09-10', matched: 100, net: 10000, uncoveredDays: 0 });
    expect(c.perOrder).toBe(100);
    expect(c.orders.notes[0].ar).toContain('1 يوم'); // يوم 11 مضى بلا تقرير
    // بعد انتهاء الشهر نفسه لا عذر للنقص
    const later = await cost(a.v.id, F, T, at('2025-10-02', 9));
    expect(later.orders).toMatchObject({ status: 'INCOMPLETE', through: null, uncoveredDays: 20 });
    expect(later.perOrder).toBeNull();
  });
  it('يوم ناقص وسط الفترة الجارية نقص حقيقي، وتقرير بفترة مستقبلية لا يغطي ما بعد رفعه', async () => {
    const F2 = '2025-11-01', T2 = '2025-11-30', a = await pair('2025-10-25', '2025-12-05');
    const x = await load('جارٍ-2', F2, '2025-11-03', csv(`daily,,,${F2},${a.code},5`));
    const y = await load('جارٍ-2', '2025-11-05', T2, csv(`daily,,,2025-11-05,${a.code},5`));
    await prisma.orderImport.updateMany({ where: { id: { in: [x.id, y.id] } }, data: { createdAt: at('2025-11-06', 9) } });
    const c = await cost(a.v.id, F2, T2, at('2025-11-08', 9));
    expect(c.orders).toMatchObject({ status: 'INCOMPLETE', through: '2025-11-06', uncoveredDays: 1 });
  });
  it('لا يُقبل تقرير تنتهي فترته في المستقبل', async () => {
    const today = todayRiyadh();
    await expectDomain(previewImport(await ops(), { sourceName: 'جارٍ-3', periodStart: today, periodEnd: addDays(today, 1), fileName: 'f.csv', buf: csv() }));
  });
});

async function rentable() {
  const o = await ops(), v = await freshVehicle();
  const office = await prisma.rentalOffice.findFirstOrThrow();
  const c = await prisma.contract.create({ data: { companyId: o.user.companyId, officeId: office.id, number: `REG-${v.id}`, startDate: '2026-01-01', endDate: '2026-12-31', pricingBasis: 'MONTHLY', alertDays: 30, vehicles: { create: [{ vehicleId: v.id, rentAmount: 90000 }] } } });
  const rent = (m: string, last: string) => ({ contractId: c.id, vehicleId: v.id, serviceStart: `2026-${m}-01`, serviceEnd: `2026-${m}-${last}`, amount: 90000, docDate: `2026-${m}-01` });
  return { v, c, rent };
}

describe('2) إعداد الإيجار بعد الرفض', () => {
  it('يُعاد الإعداد بعد كل رفض، ويبقى المرفوض في السجل، ولا يتكرر القائم', async () => {
    const { v, rent } = await rentable(), ow = await owner(), o = await ops();
    const first = await prepareRent(o, rent('03', '31'));
    await expectDomain(prepareRent(o, rent('03', '31')), 'CONFLICT');
    await decideExpense(ow, first.id, false, 'المبلغ غير صحيح');
    const second = await prepareRent(o, { ...rent('03', '31'), amount: 80000 });
    await decideExpense(ow, second.id, false, 'ما زال غير صحيح');
    const third = await prepareRent(o, { ...rent('03', '31'), amount: 85000 });
    await decideExpense(ow, third.id, true);
    expect(new Set([first.sourceRef, second.sourceRef, third.sourceRef]).size).toBe(3);
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(3);
    expect((await cost(v.id, '2026-03-01', '2026-03-31')).rent).toBe(85000);
    await expectDomain(prepareRent(o, rent('03', '31')), 'CONFLICT');
  });
  it('طلبان متزامنان لا ينشئان سجلين', async () => {
    const { v, rent } = await rentable(), o = await ops();
    const r = await Promise.allSettled([prepareRent(o, rent('04', '30')), prepareRent(o, rent('04', '30'))]);
    expect(r.filter((x) => x.status === 'fulfilled')).toHaveLength(1);
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(1);
  });
});

describe('3) التحقق من التصحيح', () => {
  const fix = (o: object) => ({ vehicleId: null, description: 'تصحيح', docDate: '2026-05-01', serviceStart: '2026-05-01', serviceEnd: '2026-05-31', vatMode: 'INCLUSIVE' as const, vatRateBp: 1500, amount: 90000, reason: 'تصحيح اختبار', ...o });
  it('الإيجار: لا صفر ولا سالب ولا فترة معكوسة أو متداخلة أو خارج العقد', async () => {
    const { rent } = await rentable(), o = await ops();
    await prepareRent(o, rent('06', '30'));
    const e = await prepareRent(o, rent('05', '31'));
    for (const bad of [{ amount: 0 }, { amount: -5 }, { amount: 10.5 }, { serviceStart: '2026-05-20', serviceEnd: '2026-05-10' }, { serviceEnd: '2026-02-30' }, { docDate: 'غير تاريخ' }, { vatRateBp: 9000 }, { vatMode: 'X' as never }, { serviceStart: '2025-12-15', serviceEnd: '2026-01-10' }]) await expectDomain(correctExpense(o, e.id, fix(bad)));
    await expectDomain(correctExpense(o, e.id, fix({ serviceEnd: '2026-06-02' })), 'CONFLICT');
    expect(await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ total: 90000, serviceEnd: '2026-05-31' });
    expect(await prisma.expenseRevision.count({ where: { expenseId: e.id } })).toBe(0);
    await correctExpense(o, e.id, fix({ amount: 70000, serviceEnd: '2026-05-20' }));
    expect(await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).toMatchObject({ total: 70000, serviceEnd: '2026-05-20', status: 'PENDING' });
  });
  it('الوقود: مبلغ موجب ويوم واحد', async () => {
    const o = await ops(), v = await freshVehicle(), day = '2026-05-05';
    const e = await prisma.expense.create({ data: { companyId: o.user.companyId, vehicleId: v.id, categoryId: (await category('fuel')).id, description: 'وقود', source: 'FUEL_PROVIDER', sourceRef: `reg-${v.id}`, docDate: day, serviceStart: day, serviceEnd: day, vatMode: 'INCLUSIVE', vatRateBp: 1500, net: 4348, vat: 652, total: 5000, createdById: o.user.id } });
    const f = (x: object) => fix({ docDate: day, serviceStart: day, serviceEnd: day, amount: 5000, ...x });
    await expectDomain(correctExpense(o, e.id, f({ amount: 0 })));
    await expectDomain(correctExpense(o, e.id, f({ serviceEnd: '2026-05-06' })));
    await prisma.fuelTransaction.create({ data: { companyId: o.user.companyId, provider: 'DEMO', externalId: `reg-${v.id}`, externalVehicleId: 'x', vehicleId: v.id, at: at(day, 10), amount: 5000, expenseId: e.id } });
    await expectDomain(correctExpense(o, e.id, f({ serviceStart: '2026-03-05', serviceEnd: '2026-03-05' })));
    await correctExpense(o, e.id, f({ amount: 5500 }));
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).total).toBe(5500);
  });
});

describe('4) المستند المحفوظ يظهر', () => {
  it('مع المصروف والتسوية، وعند إضافته لاحقًا', async () => {
    const o = await ops(), v = await freshVehicle(), files = () => inspectFiles([pdfFile()]);
    const e = await createExpense(o, { ...(await spend({ vehicleId: v.id, total: 1000 })), hasDocument: true, docException: null }, await files());
    const doc = (await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).docAttachmentId;
    expect(await prisma.attachment.findUniqueOrThrow({ where: { id: doc! } })).toMatchObject({ entity: 'expense', entityId: e.id });
    const s = await createSettlement(o, { vehicleId: v.id, kind: 'REFUND', source: 'مكتب', reason: 'استرداد', serviceStart: '2026-08-10', serviceEnd: '2026-08-10', amount: 100 }, await files());
    expect((await prisma.settlement.findUniqueOrThrow({ where: { id: s.id } })).docAttachmentId).not.toBeNull();
    const late = await createExpense(o, await spend({ vehicleId: v.id, total: 1000 }));
    expect(late.docAttachmentId).toBeNull();
    await storeFiles(o, 'expense', late.id, await files());
    const first = (await prisma.expense.findUniqueOrThrow({ where: { id: late.id } })).docAttachmentId;
    expect(first).not.toBeNull();
    await storeFiles(o, 'expense', late.id, await files());
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: late.id } })).docAttachmentId).toBe(first);
    const { approvals } = await import('@/server/api/data');
    const list = await approvals(await owner());
    expect(list.expenses.find((x) => x.id === e.id)?.hasDocument).toBe(true);
  });
});

describe('5) إعادة المعتمد للمراجعة للمالك افتراضيًا', () => {
  it('مسؤول التشغيل يُرفض من الخادم، ويُسمح لمن منحه المالك الصلاحية', async () => {
    const ow = await owner(), o = await ops(), v = await freshVehicle();
    expect(DEFAULT_OPS).not.toContain('expenses.return');
    expect(o.perms.has('expenses.create')).toBe(true);
    const e = await createExpense(o, await spend({ vehicleId: v.id, total: 1000 }));
    await decideExpense(ow, e.id, true);
    await expectDomain(returnForReview(o, e.id, 'أريد تعديله'), 'FORBIDDEN');
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe('APPROVED');
    const role = await prisma.role.findUniqueOrThrow({ where: { id: o.user.roleId } });
    try {
      await saveRole(ow, { id: role.id, nameAr: role.nameAr, nameEn: role.nameEn, kind: 'STAFF', permissions: [...parsePerms(role.permissions), 'expenses.return'] });
      await returnForReview((await loadCtx(o.user.id))!, e.id, 'المبلغ خطأ');
    } finally { await prisma.role.update({ where: { id: role.id }, data: { permissions: role.permissions } }); }
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).status).toBe('RETURNED');
    const e2 = await createExpense(o, await spend({ vehicleId: v.id, total: 1000 }));
    await decideExpense(ow, e2.id, true);
    await returnForReview(ow, e2.id, 'مراجعة المالك');
  });
});
