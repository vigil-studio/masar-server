import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { correctExpense, createExpense, createSettlement, decideExpense, decideSettlement, returnForReview } from '@/server/expenses';
import { prepareRent, saveContract } from '@/server/contracts';
import { at, byHand, category, contract, cost, freshVehicle, no, ops, owner, paid, spend, uid } from './kit';

const D = '2025-05-10', M = ['2025-05-01', '2025-05-31'] as const;
const day = { docDate: D, serviceStart: D, serviceEnd: D };
const fix = (vehicleId: number, total: number, reason = 'تصحيح مبلغ') => ({ vehicleId, description: 'مصروف مصحح', ...day, vatMode: 'INCLUSIVE' as const, vatRateBp: 1500, amount: total, docException: 'اختبار', reason });
const st = async (id: number) => (await prisma.expense.findUniqueOrThrow({ where: { id } })).status;

describe('تسجيل المصروف', () => {
  it.each<[string, object]>([
    ['مبلغ صفر', { total: 0 }], ['مبلغ سالب', { total: -100 }], ['كسر هللة', { total: 10.5 }], ['تاريخ مستند خاطئ', { docDate: '2025-02-30' }], ['فترة معكوسة', { serviceStart: '2025-05-10', serviceEnd: '2025-05-01' }],
    ['أساس ضريبة غير معروف', { vatMode: 'X' }], ['ضريبة 51٪', { vatRateBp: 5100 }], ['وصف من حرفين', { description: 'اب' }], ['بلا مستند ولا سبب', { docException: '' }], ['نوع غير موجود', { categoryId: 999999 }], ['سيارة غير موجودة', { vehicleId: 999999 }],
  ])('مرفوض: %s', async (_n, bad) => { const v = await freshVehicle(); await no(createExpense(await ops(), await spend({ vehicleId: v.id, total: 1000, ...bad } as never))); });
  it.each([['rent', /العقد/], ['fuel', /مزوّد/], ['repair', /بلاغ/]] as const)('نوع «%s» لا يُدخل كمصروف عادي', async (key, why) => { const v = await freshVehicle(); await no(createExpense(await ops(), await spend({ vehicleId: v.id, total: 1000, categoryId: (await category(key)).id })), why); });
  it('الجديد معلّق ولا يدخل التكلفة', async () => { const v = await freshVehicle(), e = await createExpense(await ops(), await spend({ vehicleId: v.id, total: 5000, ...day })); expect(await st(e.id)).toBe('PENDING'); expect(await cost(v.id, ...M)).toMatchObject({ net: 0, pending: { count: 1, amount: 5000 } }); });
});

describe('الاعتماد والمراجعة', () => {
  const one = async (total = 5000) => { const v = await freshVehicle(); return { v, e: await createExpense(await ops(), await spend({ vehicleId: v.id, total, ...day })) }; };
  it('مسؤول التشغيل لا يعتمد', async () => { const { e } = await one(); await no(decideExpense(await ops(), e.id, true), 'FORBIDDEN'); expect(await st(e.id)).toBe('PENDING'); });
  it('الرفض بلا سبب مرفوض', async () => { const { e } = await one(); await no(decideExpense(await owner(), e.id, false), /سبب/); });
  it('لا يُعتمد مرتين', async () => { const w = await owner(), { e } = await one(); await decideExpense(w, e.id, true); await no(decideExpense(w, e.id, true)); });
  it('اعتماد ورفض في اللحظة نفسها: قرار واحد فقط', async () => { const w = await owner(), { e } = await one(); const r = await Promise.allSettled([decideExpense(w, e.id, true), decideExpense(w, e.id, false, 'لا')]); expect(r.filter((x) => x.status === 'fulfilled').length).toBe(1); });
  it('المرفوض يبقى خارج التكلفة ولا يُعاد للمراجعة', async () => { const w = await owner(), { v, e } = await one(); await decideExpense(w, e.id, false, 'مكرر'); expect((await cost(v.id, ...M)).net).toBe(0); await no(returnForReview(w, e.id, 'سبب')); });
  it('المعتمد لا يُعدّل مباشرة', async () => { const { v, e } = await one(); await decideExpense(await owner(), e.id, true); await no(correctExpense(await ops(), e.id, fix(v.id, 100)), /للمراجعة/); });
  it('المُعاد يخرج من التكلفة، ثم يعود بالمبلغ الجديد بعد الاعتماد', async () => {
    const w = await owner(), { v, e } = await one(); await decideExpense(w, e.id, true); expect((await cost(v.id, ...M)).net).toBe(5000);
    await returnForReview(w, e.id, 'مبلغ خاطئ'); expect(await cost(v.id, ...M)).toMatchObject({ net: 0, returned: { count: 1, amount: 5000 } });
    await correctExpense(await ops(), e.id, fix(v.id, 4000)); expect((await cost(v.id, ...M)).net).toBe(0); await decideExpense(w, e.id, true); expect((await cost(v.id, ...M)).net).toBe(4000);
  });
  it('الإعادة بلا سبب مرفوضة', async () => { const w = await owner(), { e } = await one(); await decideExpense(w, e.id, true); await no(returnForReview(w, e.id, ''), /سبب/); });
  it('التصحيح يحفظ المبلغ السابق', async () => { const { v, e } = await one(); await correctExpense(await ops(), e.id, fix(v.id, 700)); expect(JSON.parse((await prisma.expenseRevision.findFirstOrThrow({ where: { expenseId: e.id } })).before).total).toBe(5000); });
  it('التصحيح بلا سبب أو بمبلغ صفر مرفوض', async () => { const { v, e } = await one(); await no(correctExpense(await ops(), e.id, fix(v.id, 100, '')), /سبب/); await no(correctExpense(await ops(), e.id, fix(v.id, 0)), /المبلغ/); });
  it('المرفوض نهائيًا لا يُصحّح', async () => { const { v, e } = await one(); await decideExpense(await owner(), e.id, false, 'مكرر'); await no(correctExpense(await ops(), e.id, fix(v.id, 100))); });
  it('كل قرار في السجل باسم من اتخذه', async () => { const w = await owner(), { e } = await one(); await decideExpense(w, e.id, true); expect((await prisma.auditLog.findFirstOrThrow({ where: { entity: 'expense', entityId: e.id, action: 'expense.approve' } })).actorId).toBe(w.user.id); });
});

describe('المصروف المشترك', () => {
  const shared = async (parts: (a: number, b: number) => { vehicleId: number; total: number }[], total = 10001) => { const a = await freshVehicle(), b = await freshVehicle(); return { a, b, p: createExpense(await ops(), await spend({ vehicleId: null as never, total, allocations: parts(a.id, b.id), ...day })) }; };
  it.each<[string, (a: number, b: number) => { vehicleId: number; total: number }[]]>([
    ['سيارة واحدة', (a) => [{ vehicleId: a, total: 10001 }]], ['سيارة مكررة', (a) => [{ vehicleId: a, total: 5000 }, { vehicleId: a, total: 5001 }]], ['المجموع أقل بهللة', (a, b) => [{ vehicleId: a, total: 5000 }, { vehicleId: b, total: 5000 }]],
    ['نصيب صفر', (a, b) => [{ vehicleId: a, total: 10001 }, { vehicleId: b, total: 0 }]], ['سيارة غير موجودة', (a) => [{ vehicleId: a, total: 5000 }, { vehicleId: 999999, total: 5001 }]],
  ])('مرفوض: %s', async (_n, f) => { await no((await shared(f)).p); });
  it('كل سيارة تتحمل نصيبها فقط، والصافي والضريبة يساويان الفاتورة', async () => {
    const { a, b, p } = await shared((x, y) => [{ vehicleId: x, total: 3334 }, { vehicleId: y, total: 6667 }]), e = await p; await decideExpense(await owner(), e.id, true);
    expect([(await cost(a.id, ...M)).net, (await cost(b.id, ...M)).net]).toEqual([3334, 6667]);
    const al = await prisma.expenseAllocation.findMany({ where: { expenseId: e.id } }); expect(al.reduce((s, x) => s + x.net, 0)).toBe(e.net); expect(al.reduce((s, x) => s + x.vat, 0)).toBe(e.vat);
  });
});

describe('توزيع المصروف على الأشهر مقابل حساب يدوي', () => {
  it.each<[string, number, string, string, [string, string][]]>([
    ['داخل شهر واحد', 9999, '2025-05-05', '2025-05-20', [['2025-05-01', '2025-05-31']]],
    ['يعبر شهرين', 100000, '2025-05-20', '2025-06-10', [['2025-05-01', '2025-05-31'], ['2025-06-01', '2025-06-30']]],
    ['يعبر السنة', 77777, '2024-12-15', '2025-01-14', [['2024-12-01', '2024-12-31'], ['2025-01-01', '2025-01-31']]],
    ['فبراير كبيسة', 33333, '2024-02-01', '2024-03-31', [['2024-02-01', '2024-02-29'], ['2024-03-01', '2024-03-31']]],
    ['ثلاث هللات على ثلاثة أشهر', 3, '2025-04-01', '2025-06-30', [['2025-04-01', '2025-04-30'], ['2025-05-01', '2025-05-31'], ['2025-06-01', '2025-06-30']]],
  ])('%s', async (_n, total, s, e, months) => {
    const v = await freshVehicle(); await paid({ vehicleId: v.id, total, docDate: s, serviceStart: s, serviceEnd: e }); let sum = 0;
    for (const [f, t] of months) { const got = (await cost(v.id, f, t)).net; expect(got).toBe(byHand(total, s, e, f, t)); sum += got; }
    expect(sum).toBe(total);
  });
});

describe('الخصم والاسترداد', () => {
  const s = async (o = {}) => ({ vehicleId: (await freshVehicle()).id, kind: 'DISCOUNT', source: 'المكتب', reason: 'تعويض توقف', serviceStart: D, serviceEnd: D, amount: 2000, ...o });
  it.each<[string, object]>([['نوع غير معروف', { kind: 'X' }], ['بلا مصدر', { source: '' }], ['مبلغ صفر', { amount: 0 }], ['فترة معكوسة', { serviceEnd: '2025-05-01' }]])('مرفوض: %s', async (_n, bad) => { await no(createSettlement(await ops(), await s(bad))); });
  it('يُخصم بعد اعتماد المالك فقط', async () => {
    const o = await ops(), v = await freshVehicle(); await paid({ vehicleId: v.id, total: 10000, ...day }); const x = await createSettlement(o, await s({ vehicleId: v.id }));
    expect((await cost(v.id, ...M)).net).toBe(10000); await no(decideSettlement(o, x.id, true), 'FORBIDDEN'); await decideSettlement(await owner(), x.id, true); expect(await cost(v.id, ...M)).toMatchObject({ expenses: 10000, settlements: 2000, net: 8000 });
  });
  it('المرفوض لا يُخصم، والرفض يحتاج سببًا، والقرار مرة واحدة', async () => { const w = await owner(), i = await s(), x = await createSettlement(await ops(), i); await no(decideSettlement(w, x.id, false), /سبب/); await decideSettlement(w, x.id, false, 'غير صحيح'); await no(decideSettlement(w, x.id, true)); expect((await cost(i.vehicleId, ...M)).settlements).toBe(0); });
  it('تسوية على شهرين تُوزع بالأيام', async () => { const i = await s({ amount: 1001, serviceStart: '2025-05-25', serviceEnd: '2025-06-05' }), x = await createSettlement(await ops(), i); await decideSettlement(await owner(), x.id, true); expect((await cost(i.vehicleId, ...M)).settlements).toBe(byHand(1001, '2025-05-25', '2025-06-05', ...M)); });
});

describe('العقود', () => {
  it.each<[string, object]>([
    ['بلا رقم', { number: ' ' }], ['نهاية قبل البداية', { endDate: '2024-01-01' }], ['أساس تسعير غير معروف', { pricingBasis: 'YEARLY' }], ['حد كيلومترات بلا نطاق', { kmLimit: 5000 }], ['حد كيلومترات صفر', { kmLimit: 0, kmLimitScope: 'PER_MONTH' }], ['بلا سيارات', { vehicles: [] }], ['مكتب غير موجود', { officeId: 999999 }],
  ])('مرفوض: %s', async (_n, bad) => { const v = await freshVehicle(); await no(contract([v.id], bad)); });
  it('سيارة مكررة أو إيجار صفر', async () => { const v = await freshVehicle(); await no(contract([v.id, v.id]), /مكررة/); await no(contract([], { vehicles: [{ vehicleId: v.id, rentAmount: 0 }] }), /الإيجار/); });
  it('السيارة المملوكة لا تدخل عقد إيجار', async () => { const v = await freshVehicle(); await prisma.vehicle.update({ where: { id: v.id }, data: { ownership: 'OWNED' } }); await no(contract([v.id]), /المملوكة/); });
  it('عقدان متداخلان للسيارة مرفوضان، والمتتاليان مقبولان', async () => { const v = await freshVehicle(); await contract([v.id]); await no(contract([v.id], { startDate: '2025-12-31', endDate: '2026-06-30' }), /عقد آخر/); await contract([v.id], { startDate: '2026-01-01', endDate: '2026-06-30' }); });
  it('رقم عقد مكرر مرفوض عند الإضافة', async () => { const number = uid('C'); await contract([(await freshVehicle()).id], { number }); await no(contract([(await freshVehicle()).id], { number }), /مستخدم/); });
  it('تعديل عقد إلى رقم عقد آخر مرفوض برسالة واضحة', async () => { const number = uid('C'), b = await freshVehicle(); await contract([(await freshVehicle()).id], { number }); const id = await contract([b.id]); await no(contract([b.id], { id, number }), /مستخدم/); });
});

describe('الإيجار', () => {
  const rent = async (o = {}) => { const v = await freshVehicle(), contractId = await contract([v.id]); return { v, i: { contractId, vehicleId: v.id, serviceStart: M[0], serviceEnd: M[1], amount: 90000, docDate: M[0], ...o } }; };
  it.each<[string, object]>([['خارج مدة العقد', { serviceStart: '2025-12-15', serviceEnd: '2026-01-14' }], ['مبلغ صفر', { amount: 0 }], ['سيارة ليست في العقد', { vehicleId: 999999 }], ['فترة معكوسة', { serviceEnd: '2025-04-01' }]])('مرفوض: %s', async (_n, bad) => { await no(prepareRent(await ops(), (await rent(bad)).i)); });
  it('لا يتكرر للشهر نفسه، والشهر التالي مقبول', async () => { const o = await ops(), { i } = await rent(); await prepareRent(o, i); await no(prepareRent(o, { ...i, serviceStart: '2025-05-31', serviceEnd: '2025-06-29' }), 'CONFLICT'); await prepareRent(o, { ...i, serviceStart: '2025-06-01', serviceEnd: '2025-06-30' }); });
  it('خمس ضغطات متزامنة تنشئ سجلًا واحدًا', async () => { const o = await ops(), { v, i } = await rent(); await Promise.allSettled(Array.from({ length: 5 }, () => prepareRent(o, i))); expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(1); });
  it('لا يُحسب قبل الاعتماد، ثم يُحسب مرة كإيجار', async () => { const { v, i } = await rent(), e = await prepareRent(await ops(), i); expect((await cost(v.id, ...M)).rent).toBe(0); await decideExpense(await owner(), e.id, true); expect(await cost(v.id, ...M)).toMatchObject({ rent: 90000, fuel: 0, repair: 0, other: 0, net: 90000 }); });
  it('نصف الشهر يأخذ نصيب أيامه', async () => { const { v, i } = await rent(), e = await prepareRent(await ops(), i); await decideExpense(await owner(), e.id, true); expect((await cost(v.id, M[0], '2025-05-15')).rent).toBe(byHand(90000, ...M, M[0], '2025-05-15')); });
  it('التوقف لا يخصم من الإيجار تلقائيًا، وساعاته تظهر منفصلة', async () => {
    const { v, i } = await rent(), e = await prepareRent(await ops(), i); await decideExpense(await owner(), e.id, true); await prisma.downtime.create({ data: { vehicleId: v.id, startAt: at('2025-05-10', 0), endAt: at('2025-05-12', 0), reason: 'اختبار', startedBy: (await ops()).user.id } });
    const c = await cost(v.id, ...M); expect(c.rent).toBe(90000); expect(c.downtimeMs).toBe(48 * 3600_000);
  });
  it.each<[string, (v: number) => Promise<object>]>([['تقصير المدة', async () => ({ endDate: '2025-05-20' })], ['تأخير البداية', async () => ({ startDate: '2025-05-15' })], ['استبدال السيارة', async () => ({ vehicles: [{ vehicleId: (await freshVehicle()).id, rentAmount: 90000 }] })]])('تعديل العقد لا يُخرج إيجارًا مسجّلًا منه: %s', async (_n, change) => {
    const { v, i } = await rent(), w = await owner(), c = await prisma.contract.findUniqueOrThrow({ where: { id: i.contractId } }); await prepareRent(await ops(), i);
    const same = { id: c.id, officeId: c.officeId, number: c.number, startDate: c.startDate, endDate: c.endDate, pricingBasis: c.pricingBasis, vehicles: [{ vehicleId: v.id, rentAmount: 90000 }], services: [] } as never as Parameters<typeof saveContract>[1];
    await no(saveContract(w, { ...same, ...(await change(v.id)) }), /يخرج عن العقد/); await saveContract(w, { ...same, endDate: '2026-01-31' }); expect((await prisma.contract.findUniqueOrThrow({ where: { id: c.id } })).endDate).toBe('2026-01-31');
  });
});
