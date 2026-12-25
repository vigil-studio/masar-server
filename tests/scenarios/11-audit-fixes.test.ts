/**
 * اختبارات دفعة المبالغ والعهد والسجلات (ديسمبر 2026): كل اختبار يثبت سلوكًا أُصلح، حتى لا يعود الخطأ.
 */
import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { amountTooBig, MAX_AMOUNT, parseSar } from '@/lib/money';
import { addDays, isServicePeriod, monthRange } from '@/lib/time';
import { byCode } from '@/lib/sort';
import { sumCosts, computeCosts } from '@/server/costs';
import { approveMany, correctExpense, createExpense, createSettlement, decideExpense, decideSettlement, reopenFuel, returnForReview, voidSettlement } from '@/server/expenses';
import { approveReturn, assignVehicle, confirmPickup, rejectReturn, requestReturn } from '@/server/custody';
import { addEstimate, changeStage, createIssue, decideEstimate } from '@/server/issues';
import { archiveVehicle, createVehicle } from '@/server/vehicles';
import { archiveContract, prepareRent } from '@/server/contracts';
import { addManualReading, correctReading } from '@/server/odometer';
import { inspectFiles } from '@/server/files';
import { saveSetting } from '@/server/admin';
import { updateUser } from '@/server/users';
import { alertsFor } from '@/server/alerts';
import { buildReport } from '@/server/reports';
import { TODAY, at, back, cid, contract, cost, freshDriver, freshVehicle, inCustody, issueOn, load, no, ops, owner, paid, pair, pngFile, spend, stage, uid } from './kit';

const expOf = (id: number) => prisma.expense.findUniqueOrThrow({ where: { id } });
const pending = async (vehicleId: number, total = 10000, o = {}) => createExpense(await ops(), await spend({ vehicleId, total, ...o }));
const outcomes = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).map((r) => (r.status === 'fulfilled' ? 'OK' : (r.reason as { code?: string }).code ?? (r.reason as Error).message));
const fix = async (vehicleId: number, total: number, o = {}) => ({ ...(await spend({ vehicleId, total, ...o })), reason: 'تصحيح للاختبار' });

describe('قرار المالك على نسخة المصروف التي رآها', () => {
  it('صُحّح المبلغ بعد أن عرضته الصفحة: الاعتماد بالنسخة القديمة يُرفض ولا يتغير شيء', async () => {
    const v = await freshVehicle(), e = await pending(v.id, 10000), seen = (await expOf(e.id)).rev;
    await correctExpense(await ops(), e.id, await fix(v.id, 900000));
    await no(decideExpense(await owner(), e.id, true, '', false, seen), 'CONFLICT');
    expect((await expOf(e.id)).status).toBe('PENDING');
    const now = await expOf(e.id); expect(now.rev).toBe(seen + 1); expect(now.total).toBe(900000);
    await decideExpense(await owner(), e.id, true, '', false, now.rev);
    expect((await expOf(e.id)).status).toBe('APPROVED');
  });
  it('قراران في اللحظة نفسها: واحد فقط يُسجَّل', async () => {
    const e = await pending((await freshVehicle()).id), w = await owner();
    const r = await outcomes([decideExpense(w, e.id, true), decideExpense(w, e.id, false, 'مكرر')]);
    expect(r.filter((x) => x === 'OK').length).toBe(1); expect(r).toContain('CONFLICT');
    expect(await prisma.auditLog.count({ where: { entity: 'expense', entityId: e.id, action: { in: ['expense.approve', 'expense.reject'] } } })).toBe(1);
  });
  it('تصحيحان في اللحظة نفسها: الثاني يُرفض ولا يطمس الأول', async () => {
    const v = await freshVehicle(), e = await pending(v.id), o = await ops();
    const r = await outcomes([correctExpense(o, e.id, await fix(v.id, 2000)), correctExpense(o, e.id, await fix(v.id, 3000))]);
    const n = await expOf(e.id);
    expect(n.rev).toBe(r.filter((x) => x === 'OK').length);
    expect(await prisma.expenseRevision.count({ where: { expenseId: e.id } })).toBe(n.rev);
  });
  it('المالك يرفض المُعاد للمراجعة مباشرة، ولا يعتمده قبل تصحيحه', async () => {
    const v = await freshVehicle(), e = await paid({ vehicleId: v.id, total: 5000 }), w = await owner();
    await returnForReview(w, e.id, 'مبلغ خاطئ');
    await no(decideExpense(w, e.id, true), 'CONFLICT');
    await decideExpense(w, e.id, false, 'لا حاجة له');
    expect((await expOf(e.id)).status).toBe('REJECTED');
    expect((await cost(v.id, back(3), TODAY)).net).toBe(0);
  });
});

describe('الاعتماد الجماعي', () => {
  it('يعتمد السليم ويترك ما تغيّر مع سببه', async () => {
    const v = await freshVehicle(), a = await pending(v.id, 1000), b = await pending(v.id, 2000), w = await owner();
    await correctExpense(await ops(), b.id, await fix(v.id, 7000));
    const r = await approveMany(w, [{ id: a.id, rev: 0 }, { id: b.id, rev: 0 }, { id: a.id, rev: 0 }], 'اعتماد جماعي');
    expect(r.approved).toBe(1); expect(r.skipped.map((x) => x.id)).toEqual([b.id]); expect(r.skipped[0].en).toMatch(/changed/i);
    expect((await expOf(a.id)).status).toBe('APPROVED'); expect((await expOf(b.id)).status).toBe('PENDING');
  });
  it('الفارغ والأكبر من 500 وغير المالك: رفض واضح', async () => {
    const w = await owner();
    await no(approveMany(w, [], '')); await no(approveMany(w, Array.from({ length: 501 }, (_, i) => ({ id: i + 1 })), ''));
    await no(approveMany(await ops(), [{ id: 1 }], ''), 'FORBIDDEN');
  });
  it('تجاوز التقدير لا يمر ضمن الاعتماد الجماعي', async () => {
    const v = await freshVehicle(), i = await issueOn(v.id), o = await ops(), w = await owner();
    const est = await addEstimate(o, i.id, 10000); await decideEstimate(w, est.id, true);
    const cat = await prisma.expenseCategory.findFirstOrThrow({ where: { key: 'repair' } });
    const e = await createExpense(o, await spend({ vehicleId: v.id, total: 90000, categoryId: cat.id, issueId: i.id }));
    expect((await expOf(e.id)).overrun).toBe(true);
    const r = await approveMany(w, [{ id: e.id }], ''); expect(r.approved).toBe(0);
    expect((await expOf(e.id)).status).toBe('PENDING');
  });
});

describe('إعادة فتح الوقود وإلغاء التسوية', () => {
  const fuel = async (conflictState = 'NONE') => {
    const v = await freshVehicle(), c = await cid(), cat = await prisma.expenseCategory.findFirstOrThrow({ where: { key: 'fuel' } });
    const e = await prisma.expense.create({ data: { companyId: c, vehicleId: v.id, categoryId: cat.id, description: 'وقود اختبار', docDate: TODAY, serviceStart: TODAY, serviceEnd: TODAY, vatMode: 'INCLUSIVE', vatRateBp: 1500, net: 4348, vat: 652, total: 5000, status: 'PENDING', source: 'FUEL_PROVIDER', createdById: (await ops()).user.id } });
    await prisma.fuelTransaction.create({ data: { companyId: c, provider: 'WAIE', externalId: uid('f'), externalVehicleId: uid('x'), vehicleId: v.id, at: new Date(), amount: 5000, expenseId: e.id, conflictState } });
    return { v, e };
  };
  it('رُفض بالخطأ: يرجع للاعتماد ثم يُحسب مرة واحدة', async () => {
    const { v, e } = await fuel(), w = await owner();
    await decideExpense(w, e.id, false, 'بالخطأ');
    await no(reopenFuel(await ops(), e.id, 'سبب'), 'FORBIDDEN'); await no(reopenFuel(w, e.id, ''));
    await reopenFuel(w, e.id, 'رُفض بالخطأ');
    const n = await expOf(e.id); expect(n.status).toBe('PENDING'); expect(n.decidedById).toBeNull(); expect(n.rev).toBe(1);
    await no(reopenFuel(w, e.id, 'مرة ثانية'));
    await decideExpense(w, e.id, true); expect((await cost(v.id, TODAY, TODAY)).fuel).toBe(5000);
  });
  it('نسخة مكررة محسومة لا تُعاد، والمصروف العادي ليس وقودًا من مزوّد', async () => {
    const { e } = await fuel('SAME'), w = await owner();
    await decideExpense(w, e.id, false, 'مكررة'); await no(reopenFuel(w, e.id, 'إعادة'), 'DUPLICATE');
    const m = await pending((await freshVehicle()).id); await decideExpense(w, m.id, false, 'رفض'); await no(reopenFuel(w, m.id, 'إعادة'));
  });
  it('إلغاء تسوية معتمدة يعيد التكلفة كما كانت ويبقى السجل', async () => {
    const v = await freshVehicle(), o = await ops(), w = await owner(); await paid({ vehicleId: v.id, total: 10000 });
    const s = await createSettlement(o, { vehicleId: v.id, serviceStart: TODAY, serviceEnd: TODAY, amount: 4000, kind: 'REFUND', source: 'مكتب', reason: 'خصم' });
    await no(voidSettlement(w, s.id, 'قبل الاعتماد'), 'CONFLICT');
    await decideSettlement(w, s.id, true); expect((await cost(v.id, TODAY, TODAY)).net).toBe(6000);
    await no(voidSettlement(w, s.id, ''));
    await voidSettlement(w, s.id, 'سُجّلت على سيارة أخرى');
    expect((await cost(v.id, TODAY, TODAY)).net).toBe(10000);
    const n = await prisma.settlement.findUniqueOrThrow({ where: { id: s.id } }); expect(n.status).toBe('REJECTED'); expect(n.decisionNote).toMatch(/سُجّلت على سيارة أخرى/);
    await no(voidSettlement(w, s.id, 'مرة ثانية'), 'CONFLICT');
  });
});

describe('حدود المبالغ والفترات والنصوص في الخادم', () => {
  it.each<[string, object]>([
    ['مبلغ فوق الحد', { total: MAX_AMOUNT + 1 }], ['مبلغ يتجاوز الحد بعد الضريبة', { total: MAX_AMOUNT, vatMode: 'EXCLUSIVE' }],
    ['سنة بخطأ كتابي', { serviceStart: '0205-01-01', serviceEnd: '2025-01-01' }], ['فترة أطول من ثلاث سنوات', { serviceStart: '2020-01-01', serviceEnd: '2025-01-01' }],
    ['تاريخ مستند في 1999', { docDate: '1999-12-31' }], ['وصف بألف حرف', { description: 'و'.repeat(1000) }],
  ])('%s يُرفض ولا يُسجَّل', async (_n, o) => {
    const v = await freshVehicle(); await no(pending(v.id, 1000, o)); expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(0);
  });
  it('المبلغ على الحد تمامًا مقبول', async () => { expect((await expOf((await pending((await freshVehicle()).id, MAX_AMOUNT)).id)).total).toBe(MAX_AMOUNT); expect(amountTooBig().code).toBe('AMOUNT_TOO_BIG'); });
  it('الإيجار والتقدير فوق الحد يُرفضان', async () => {
    const v = await freshVehicle(), c = await contract([v.id]), o = await ops();
    await no(prepareRent(o, { contractId: c, vehicleId: v.id, serviceStart: '2025-02-01', serviceEnd: '2025-02-28', amount: MAX_AMOUNT + 1, docDate: '2025-02-01' }), 'AMOUNT_TOO_BIG');
    await no(addEstimate(o, (await issueOn(v.id)).id, MAX_AMOUNT + 1), 'AMOUNT_TOO_BIG');
  });
  it.each<[string, number | null]>([['1250,50', null], ['1,250.50', 125050], ['١٢٥٠٫٥٠', 125050], ['۱۲۵۰', 125000], ['1.234', null], ['-5', null], ['', null]])('قراءة المبلغ «%s»', (s, want) => { expect(parseSar(s)).toBe(want); });
  it('فترة الخدمة: يوم واحد وثلاث سنوات مقبولة، والمقلوبة مرفوضة', () => {
    expect(isServicePeriod(TODAY, TODAY)).toBe(true); expect(isServicePeriod('2024-01-01', '2026-12-31')).toBe(true);
    expect(isServicePeriod('2024-01-02', '2024-01-01')).toBe(false); expect(isServicePeriod('2024-02-30', '2024-03-01')).toBe(false);
  });
});

describe('التكلفة والتنبيهات', () => {
  it('مصروف مشترك معلّق على ثلاث سيارات يُعدّ مرة واحدة في الأسطول بمبلغه كاملًا', async () => {
    const vs = [await freshVehicle(), await freshVehicle(), await freshVehicle()];
    await createExpense(await ops(), { ...(await spend({ vehicleId: vs[0].id, total: 9000 })), vehicleId: null, allocations: vs.map((v) => ({ vehicleId: v.id, total: 3000 })) } as never);
    const m = await computeCosts(await cid(), TODAY, TODAY, vs.map((v) => v.id)), s = sumCosts([...m.values()]);
    expect(s.pendingCount).toBe(1); expect(s.pending).toBe(9000);
  });
  it('أرشفة السيارة لا تُنقص إجمالي الأسطول', async () => {
    const v = await freshVehicle(), day = '2024-03-05'; await paid({ vehicleId: v.id, total: 7700, docDate: day, serviceStart: day, serviceEnd: day });
    const net = async () => sumCosts([...(await computeCosts(await cid(), day, day)).values()]).net;
    const a = await net(); await archiveVehicle(await owner(), v.id, 'اختبار', true); expect(await net()).toBe(a);
  });
  it('طلبات مندوب بلا عهدة في يومها: لا تُنسب لسيارة، ويُذكر عددها', async () => {
    const { v, code } = await pair(at('2024-05-01', 0), at('2024-05-04', 0));
    await load('2024-05-01', '2024-05-06', [`DAILY,,,2024-05-02,${code},10`, `DAILY,,,2024-05-05,${code},7`]);
    const c = await cost(v.id, '2024-05-01', '2024-05-06');
    expect(c.orders.matched).toBe(10); expect(c.orders.notes.some((n) => /^7 طلب/.test(n.ar) && /^7 order/.test(n.en))).toBe(true);
  });
  it('فترة أطول من 31 يومًا: القراءة على أجزاء لا تكرر يومًا ولا تسقطه', async () => {
    const { v, code } = await pair(at('2023-01-01', 0), at('2023-04-30', 0)), days = ['2023-01-01', '2023-01-31', '2023-02-01', '2023-03-03', '2023-03-04', '2023-04-10'];
    await load('2023-01-01', '2023-04-10', days.map((d, i) => `DAILY,,,${d},${code},${i + 1}`));
    expect((await cost(v.id, '2023-01-01', '2023-04-10')).orders.matched).toBe(21);
  });
  it('عهدة بدأت قبل الفترة وما زالت مفتوحة تُحسب طلباتها', async () => {
    const { v, code } = await pair(at('2022-01-01', 0)); await load('2022-06-01', '2022-06-02', [`DAILY,,,2022-06-01,${code},4`]);
    expect((await cost(v.id, '2022-06-01', '2022-06-02')).orders.matched).toBe(4);
  });
  it('صافي سالب يظهر كما هو، ويذكره التقرير حتى بلا تقرير طلبات', async () => {
    const v = await freshVehicle(), s = await createSettlement(await ops(), { vehicleId: v.id, serviceStart: TODAY, serviceEnd: TODAY, amount: 4000, kind: 'REFUND', source: 'مكتب', reason: 'استرداد' });
    await decideSettlement(await owner(), s.id, true); const c = await cost(v.id, TODAY, TODAY);
    expect(c.net).toBe(-4000); const r = await buildReport(await owner(), 'costs', TODAY, TODAY, 'ar', { vehicleIds: [v.id] });
    expect(r.notes.some((n) => n.startsWith('صافي 1 سيارة سالب'))).toBe(true);
  });
  it('عقد لم يبدأ بعد لا يُنبّه على حد كيلومتراته', async () => {
    const v = await freshVehicle(), o = await ops(); await addManualReading(o, v.id, 90000, 'قراءة اختبار');
    await contract([v.id], { startDate: addDays(TODAY, 20), endDate: addDays(TODAY, 380), kmLimit: 100, kmLimitScope: 'CONTRACT_TOTAL' });
    const km = async (id: number) => (await alertsFor(await owner())).filter((a) => a.kind === 'KM_LIMIT' && a.vehicleId === id).length;
    expect(await km(v.id)).toBe(0);
    const u = await freshVehicle(); await addManualReading(o, u.id, 90000, 'قراءة اختبار');
    await contract([u.id], { startDate: back(20), endDate: addDays(TODAY, 300), kmLimit: 100, kmLimitScope: 'CONTRACT_TOTAL', vehicles: [{ vehicleId: u.id, rentAmount: 90000, startOdometer: 80000 }] });
    expect(await km(u.id)).toBe(1); // المقارنة: العقد القائم نفسه يُنبّه
  });
  it('ترتيب السيارات طبيعي وثابت', () => {
    expect(['10', '2', 'A10', 'A2', '1'].map((code) => ({ code })).sort(byCode).map((x) => x.code)).toEqual(['1', '2', '10', 'A2', 'A10']);
    expect(monthRange(TODAY).from.endsWith('-01')).toBe(true);
  });
});

describe('العهد والمستخدمون', () => {
  it('رفض طلب التسليم يعيد العهدة فعلية، ثم يقدّم المندوب طلبًا صحيحًا ويُعتمد', async () => {
    const { d, custodyId } = await inCustody(), o = await ops();
    await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40, notes: '' });
    await no(rejectReturn(o, custodyId, '')); await no(rejectReturn(d.ctx, custodyId, 'سبب واضح'), 'FORBIDDEN');
    await rejectReturn(o, custodyId, 'الصور غير واضحة');
    const c = await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } }); expect(c.status).toBe('ACTIVE'); expect(c.returnOdometer).toBeNull(); expect(c.endAt).toBeNull();
    await no(rejectReturn(o, custodyId, 'مرة ثانية'));
    await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40, notes: '' }); await approveReturn(o, custodyId);
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } })).status).toBe('CLOSED');
  });
  it('اعتماد التسليم ورفضه في اللحظة نفسها: نتيجة واحدة', async () => {
    const { d, custodyId } = await inCustody(), o = await ops(); await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40, notes: '' });
    expect((await outcomes([approveReturn(o, custodyId), rejectReturn(o, custodyId, 'سبب واضح')])).filter((x) => x === 'OK').length).toBe(1);
  });
  it('المسؤول يسجل التسليم بالنيابة، ويُبلّغ المندوب', async () => {
    const { d, custodyId } = await inCustody(); await requestReturn(await ops(), custodyId, { odometer: 1100, fuel: 40, notes: '' });
    expect(await prisma.notification.count({ where: { userId: d.user.id, kind: 'custody.return' } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: 'custody.return_request_on_behalf', entityId: custodyId } })).toBe(1);
  });
  it('استلام يفشل: لا صورة ولا قراءة ولا تغيير حالة', async () => {
    const v = await freshVehicle(), d = await freshDriver(), o = await ops(); await addManualReading(o, v.id, 5000, 'بداية الاختبار');
    const c = await assignVehicle(o, { vehicleId: v.id, driverId: d.user.id });
    await no(confirmPickup(d.ctx, c.id, { odometer: 10, fuel: 50, notes: '' }, await inspectFiles([pngFile()])));
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: c.id } })).status).toBe('PENDING_PICKUP');
    expect(await prisma.attachment.count({ where: { entity: 'custody', entityId: c.id } })).toBe(0); expect(await prisma.odometerReading.count({ where: { vehicleId: v.id } })).toBe(1);
  });
  it.each<[string, object]>([['وقود 150', { odometer: 100, fuel: 150 }], ['وقود سالب', { odometer: 100, fuel: -1 }], ['عداد غير رقمي', { odometer: Number.NaN, fuel: 50 }], ['ملاحظة بثلاثة آلاف حرف', { odometer: 100, fuel: 50, notes: 'م'.repeat(3000) }]])('الاستلام: %s يُرفض', async (_n, i) => {
    const c = await assignVehicle(await ops(), { vehicleId: (await freshVehicle()).id, driverId: (await freshDriver()).user.id });
    await no(confirmPickup(await owner(), c.id, { notes: '', ...i } as never));
  });
  it('مندوب عليه عهدة لا يُنقل إلى دور إداري', async () => {
    const { d } = await inCustody(), r = await prisma.role.findFirstOrThrow({ where: { key: 'ops' } });
    await no(updateUser(await owner(), d.user.id, { name: d.user.name, roleId: r.id, driverCode: null }), 'OPEN_CUSTODY');
  });
});

describe('البلاغات والسيارات والعقود والعداد', () => {
  it('إعادة إرسال البلاغ نفسه لا تكرره', async () => {
    const v = await freshVehicle(), o = await ops(), clientKey = crypto.randomUUID(), i = { vehicleId: v.id, type: 'BREAKDOWN', description: 'عطل مكرر الإرسال', clientKey };
    const r = await Promise.all([createIssue(o, i), createIssue(o, i), createIssue(o, i)]);
    expect(new Set(r.map((x) => x.id)).size).toBe(1); expect(await prisma.issue.count({ where: { vehicleId: v.id } })).toBe(1);
  });
  it('إشعار تغيّر المرحلة لموظف سجّل البلاغ يفتح صفحة الموظف لا بوابة المندوب', async () => {
    const o = await ops(), i = await issueOn(), w = await owner(); await changeStage(w, i.id, await stage('WORKING'));
    const n = await prisma.notification.findFirstOrThrow({ where: { userId: o.user.id, title: { contains: `#${i.number}` } }, orderBy: { id: 'desc' } });
    expect(n.link).toBe(`/issues/${i.id}`);
  });
  it('ضغطتان على الأرشفة: لا ترجع السيارة للخدمة', async () => {
    const v = await freshVehicle(), w = await owner(); const r = await outcomes([archiveVehicle(w, v.id, 'بيع', true), archiveVehicle(w, v.id, 'بيع', true)]);
    expect(r.sort()).toEqual(['CONFLICT', 'OK']); expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v.id } })).archived).toBe(true);
  });
  it('إلغاء أرشفة عقد يتداخل مع عقد قائم يُرفض، والعقد المؤرشف لا يُعدّ له إيجار', async () => {
    const v = await freshVehicle(), w = await owner(), a = await contract([v.id]);
    await archiveContract(w, a, 'استُبدل', true);
    await no(prepareRent(w, { contractId: a, vehicleId: v.id, serviceStart: '2025-02-01', serviceEnd: '2025-02-28', amount: 90000, docDate: '2025-02-01' }));
    await contract([v.id]); await no(archiveContract(w, a, 'إرجاع', false));
    expect((await prisma.contract.findUniqueOrThrow({ where: { id: a } })).archived).toBe(true);
  });
  it('تصحيحان لقراءة واحدة: قراءة فعّالة واحدة تبقى', async () => {
    const v = await freshVehicle(), o = await ops(); await addManualReading(o, v.id, 1000, 'قراءة اختبار'); const old = await prisma.odometerReading.findFirstOrThrow({ where: { vehicleId: v.id } });
    const r = await outcomes([correctReading(o, old.id, 1100, 'خطأ كتابة'), correctReading(o, old.id, 1200, 'خطأ كتابة')]);
    expect(r.filter((x) => x === 'OK').length).toBe(1); expect(await prisma.odometerReading.count({ where: { vehicleId: v.id, supersededById: null } })).toBe(1);
  });
  it('سيارة برقم مكرر مع مستند: لا سيارة ثانية ولا ملف يتيم', async () => {
    const v = await freshVehicle(), before = await prisma.attachment.count();
    await no(createVehicle(await owner(), { code: v.code, plate: uid('P'), make: 'أ', model: 'ب', year: 2024, ownership: 'OWNED' }, await inspectFiles([pngFile()])));
    expect(await prisma.attachment.count()).toBe(before);
  });
  it('مفتاح إعداد غير معروف أو فارغ يُرفض', async () => {
    const w = await owner(); await no(saveSetting(w, 'toString' as never, 1)); await no(saveSetting(w, 'expiryDays' as never, ''));
  });
});
