import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { computeVat, splitByWeights, dayShare, parseSar } from '@/lib/money';
import { computeCosts } from '@/server/costs';
import { createExpense, decideExpense, returnForReview, correctExpense, createSettlement, decideSettlement } from '@/server/expenses';
import { createIssue, updateIssueDetails, addEstimate, decideEstimate } from '@/server/issues';
import { owner, ops, vehicle, category, freshVehicle, expectDomain } from './helpers';

const cost = async (vid: number, from: string, to: string) => (await computeCosts((await prisma.vehicle.findUniqueOrThrow({ where: { id: vid } })).companyId, from, to, [vid])).get(vid)!;
const base = (vehicleId: number, categoryId: number, amount: number, d = '2026-08-10') => ({ vehicleId, categoryId, description: 'اختبار', docDate: d, serviceStart: d, serviceEnd: d, vatMode: 'INCLUSIVE' as const, vatRateBp: 1500, amount, hasDocument: false, docException: 'اختبار آلي' });

describe('حساب المبالغ', () => {
  it('الضريبة: شامل وغير شامل وغير خاضع، والتقريب يتطابق', () => {
    expect(computeVat(11500, 'INCLUSIVE', 1500)).toEqual({ net: 10000, vat: 1500, total: 11500 });
    expect(computeVat(10000, 'EXCLUSIVE', 1500)).toEqual({ net: 10000, vat: 1500, total: 11500 });
    expect(computeVat(10000, 'EXEMPT', 1500)).toEqual({ net: 10000, vat: 0, total: 10000 });
    for (const a of [1, 7, 99, 101, 12345, 99999]) { const r = computeVat(a, 'INCLUSIVE', 1500); expect(r.net + r.vat).toBe(r.total); expect(r.total).toBe(a); }
  });
  it('التوزيع المشترك يساوي الإجمالي بالهللة', () => {
    const parts = splitByWeights(23000, [1, 1, 1]);
    expect(parts.reduce((a, b) => a + b, 0)).toBe(23000);
    expect(parts).toEqual([7667, 7667, 7666]);
  });
  it('التوزيع على أيام الخدمة عبر الأشهر بلا فقد ولا تكرار', () => {
    // 31 يومًا من 15 ديسمبر إلى 14 يناير، 3100 هللة
    const dec = dayShare(3100, 31, 0, 17), jan = dayShare(3100, 31, 17, 31);
    expect(dec + jan).toBe(3100);
    expect(dec).toBe(1700);
    const odd = [dayShare(1000, 3, 0, 1), dayShare(1000, 3, 1, 2), dayShare(1000, 3, 2, 3)];
    expect(odd.reduce((a, b) => a + b, 0)).toBe(1000);
  });
  it('قراءة المبالغ', () => {
    expect(parseSar('1,200.50')).toBe(120050);
    expect(parseSar('١٢٠٠')).toBe(120000);
    expect(parseSar('abc')).toBeNull();
  });
});

describe('مثال السيارة 12 (نوفمبر 2026)', () => {
  it('1,200 ÷ 400 = 3 ريال للطلب', async () => {
    const v = await vehicle('12');
    const c = await cost(v.id, '2026-11-01', '2026-11-30');
    expect(c.rent).toBe(90000);
    expect(c.fuel).toBe(20000);
    expect(c.repair).toBe(10000);
    expect(c.net).toBe(120000);
    expect(c.orders.status).toBe('OK');
    expect(c.orders.matched).toBe(400);
    expect(c.perOrder).toBe(300);
  });
});

describe('الاعتماد والحساب', () => {
  it('غير المعتمد لا يُحسب، والمعتمد يُحسب مرة واحدة', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const wash = await category('wash');
    const e = await createExpense(o, base(v.id, wash.id, 5000));
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(0);
    await decideExpense(ow, e.id, true);
    const c = await cost(v.id, '2026-08-01', '2026-08-31');
    expect(c.net).toBe(5000);
    expect(c.pending.count).toBe(0);
  });
  it('المرفوض لا يُحسب', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const e = await createExpense(o, base(v.id, (await category('parking')).id, 1500));
    await expectDomain(decideExpense(ow, e.id, false));
    await decideExpense(ow, e.id, false, 'مستند غير واضح');
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(0);
  });
  it('المستند مطلوب أو استثناء بسبب', async () => {
    const o = await ops();
    const v = await freshVehicle();
    await expectDomain(createExpense(o, { ...base(v.id, (await category('wash')).id, 100), docException: '' }));
  });
  it('الإيجار والوقود لا يُدخلان يدويًا', async () => {
    const o = await ops();
    const v = await freshVehicle();
    await expectDomain(createExpense(o, base(v.id, (await category('rent')).id, 100)));
    await expectDomain(createExpense(o, base(v.id, (await category('fuel')).id, 100)));
  });
  it('الصيانة المشمولة لا تضيف تكلفة: فاتورة إصلاح على بلاغ مشمول تُرفض', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const i = await createIssue(o, { vehicleId: v.id, type: 'PERIODIC', description: 'صيانة دورية مشمولة' });
    await updateIssueDetails(o, i.id, { coverage: 'COVERED' });
    await expectDomain(addEstimate(o, i.id, 30000));
    await expectDomain(createExpense(o, { ...base(v.id, (await category('repair')).id, 30000), issueId: i.id }));
    expect((await cost(v.id, '2026-01-01', '2026-12-31')).repair).toBe(0);
  });
  it('الإصلاح غير المشمول: تقدير ثم فاتورة، والتجاوز يحتاج موافقة صريحة جديدة', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const i = await createIssue(o, { vehicleId: v.id, type: 'BREAKDOWN', description: 'عطل غير مشمول' });
    await updateIssueDetails(o, i.id, { coverage: 'NOT_COVERED' });
    const repair = await category('repair');
    await expectDomain(createExpense(o, { ...base(v.id, repair.id, 50000), issueId: i.id }));
    const est = await addEstimate(o, i.id, 40000);
    await decideEstimate(ow, est.id, true);
    const e = await createExpense(o, { ...base(v.id, repair.id, 46000), issueId: i.id });
    expect(e.overrun).toBe(true);
    await expectDomain(decideExpense(ow, e.id, true));
    await decideExpense(ow, e.id, true, 'موافق على الفرق', true);
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).repair).toBe(46000);
  });
  it('الإعادة للمراجعة ثم التصحيح بلا ازدواج، مع حفظ القيمة السابقة', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const e = await createExpense(o, base(v.id, (await category('fees')).id, 10000));
    await decideExpense(ow, e.id, true);
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(10000);
    await returnForReview(ow, e.id, 'المبلغ خطأ');
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(0);
    await correctExpense(o, e.id, { ...base(v.id, 0, 12000), reason: 'تصحيح المبلغ' });
    await decideExpense(ow, e.id, true);
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(12000);
    const revs = await prisma.expenseRevision.findMany({ where: { expenseId: e.id } });
    expect(revs.length).toBeGreaterThanOrEqual(1);
    expect(revs.some((r) => JSON.parse(r.before).total === 10000)).toBe(true);
  });
  it('المصروف المشترك: التوزيع يجب أن يساوي الإجمالي، ويُحسب لكل سيارة مرة واحدة', async () => {
    const [ow, o] = [await owner(), await ops()];
    const [a, b] = [await freshVehicle(), await freshVehicle()];
    const wash = await category('wash');
    const sh = { ...base(0, wash.id, 10000), vehicleId: null };
    await expectDomain(createExpense(o, { ...sh, allocations: [{ vehicleId: a.id, total: 5000 }, { vehicleId: b.id, total: 4000 }] }));
    const e = await createExpense(o, { ...sh, allocations: [{ vehicleId: a.id, total: 6667 }, { vehicleId: b.id, total: 3333 }] });
    await decideExpense(ow, e.id, true);
    const ca = await cost(a.id, '2026-08-01', '2026-08-31'), cb = await cost(b.id, '2026-08-01', '2026-08-31');
    expect(ca.net + cb.net).toBe(10000);
    const allocs = await prisma.expenseAllocation.findMany({ where: { expenseId: e.id } });
    expect(allocs.reduce((s, x) => s + x.net + x.vat, 0)).toBe(10000);
  });
  it('مصروف يمتد عبر شهرين يوزّع حسب الأيام', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const e = await createExpense(o, { ...base(v.id, (await category('parking')).id, 3100), docDate: '2026-07-15', serviceStart: '2026-07-15', serviceEnd: '2026-08-14' });
    await decideExpense(ow, e.id, true);
    const jul = await cost(v.id, '2026-07-01', '2026-07-31'), aug = await cost(v.id, '2026-08-01', '2026-08-31');
    expect(jul.net).toBe(1700);
    expect(aug.net).toBe(1400);
    expect((await cost(v.id, '2026-07-01', '2026-08-31')).net).toBe(3100);
  });
  it('التسوية تُخصم بعد الاعتماد فقط', async () => {
    const [ow, o] = [await owner(), await ops()];
    const v = await freshVehicle();
    const e = await createExpense(o, base(v.id, (await category('wash')).id, 10000));
    await decideExpense(ow, e.id, true);
    const s = await createSettlement(o, { vehicleId: v.id, kind: 'REFUND', source: 'مكتب', reason: 'استرداد', serviceStart: '2026-08-10', serviceEnd: '2026-08-10', amount: 2500 });
    expect((await cost(v.id, '2026-08-01', '2026-08-31')).net).toBe(10000);
    await decideSettlement(ow, s.id, true);
    const c = await cost(v.id, '2026-08-01', '2026-08-31');
    expect(c.settlements).toBe(2500);
    expect(c.net).toBe(7500);
  });
});
