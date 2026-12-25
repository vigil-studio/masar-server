/** ما كشفته المراجعة المستقلة لدفعة الإصلاحات: سباقات لحظية، ونماذج قديمة، وصفحات لا تطابق الخادم. */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { checkLogin, hashPassword, loadCtx } from '@/lib/auth';
import { MAX_AMOUNT } from '@/lib/money';
import { AUDIT_ACTION } from '@/lib/labels';
import { correctExpense, createExpense, createSettlement, decideExpense, decideSettlement, reopenFuel, returnForReview } from '@/server/expenses';
import { approveReturn, rejectReturn, requestReturn } from '@/server/custody';
import { addEstimate, changeStage, createIssue, decideEstimate, updateIssueDetails } from '@/server/issues';
import { addAccidentNote, changeAccidentStatus, createAccident, createRepairIssue, updateAccident } from '@/server/accidents';
import { prepareRent } from '@/server/contracts';
import { assertCanAttach, custodyPhotos, inspectFiles, storeFiles } from '@/server/files';
import { setUserActive, updateUser } from '@/server/users';
import { TODAY, category, cid, contract, cost, freshVehicle, inCustody, issueOn, no, ops, owner, pngFile, spend, stage, uid } from './kit';

const codes = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).map((r) => (r.status === 'fulfilled' ? 'OK' : (r.reason as { code?: string }).code ?? 'ERR'));
const png = () => inspectFiles([pngFile()]);
let n = 0;
async function account(kind: 'OWNER' | 'DRIVER', password = 'Right-1234-x') {
  const role = await prisma.role.findFirstOrThrow({ where: { companyId: await cid(), kind } });
  return prisma.user.create({ data: { companyId: role.companyId, roleId: role.id, name: uid('حساب'), phone: `058${String(Date.now()).slice(-4)}${String(1000 + ++n).slice(-3)}`, driverCode: kind === 'DRIVER' ? uid('R-') : null, passwordHash: await hashPassword(password) } });
}

describe('الدخول وقت الذروة', () => {
  it('40 مستخدمًا بكلمات صحيحة في اللحظة نفسها: كلهم يدخلون ولا تبقى محاولة محسوبة فاشلة', async () => {
    const hash = await hashPassword('Right-1234-x'), role = await prisma.role.findFirstOrThrow({ where: { companyId: await cid(), kind: 'DRIVER' } });
    const users = await prisma.user.createManyAndReturn({ data: Array.from({ length: 40 }, (_, i) => ({ companyId: role.companyId, roleId: role.id, name: `ذروة ${i}`, phone: `0570${String(100000 + i)}`, driverCode: `PK-${i}`, passwordHash: hash })) });
    expect(new Set(await codes(users.map((u) => checkLogin(u.phone, 'Right-1234-x', null))))).toEqual(new Set(['OK']));
    expect(await prisma.loginAttempt.count({ where: { key: { in: users.map((u) => `phone:${u.phone}`) }, ok: false } })).toBe(0);
    expect(await prisma.user.count({ where: { id: { in: users.map((u) => u.id) }, lastLoginAt: null } })).toBe(0);
  }, 60_000);
  it('ضغط متكرر بكلمة صحيحة لا يعطي «محاولات كثيرة»، حتى بعد أربع محاولات خاطئة', async () => {
    const a = await account('DRIVER'), b = await account('DRIVER');
    expect(new Set(await codes(Array.from({ length: 12 }, () => checkLogin(a.phone, 'Right-1234-x', null))))).toEqual(new Set(['OK']));
    for (let i = 0; i < 4; i++) await no(checkLogin(b.phone, 'Wrong-1234-x', null), 'BAD_LOGIN');
    expect(await codes([checkLogin(b.phone, 'Right-1234-x', null), checkLogin(b.phone, 'Right-1234-x', null)])).toEqual(['OK', 'OK']);
  }, 60_000);
  it('والتخمين المتزامن يبقى محدودًا بخمس محاولات', async () => {
    const a = await account('DRIVER'), r = await codes(Array.from({ length: 25 }, (_, i) => checkLogin(a.phone, `Wrong-${i}-xx`, null)));
    expect(r.filter((x) => x === 'BAD_LOGIN').length).toBe(5); expect(r.filter((x) => x === 'RATE_LIMIT').length).toBe(20);
    await no(checkLogin(a.phone, 'Right-1234-x', null), 'RATE_LIMIT');
  }, 60_000);
});

describe('آخر مالك', () => {
  it('مالكان يعطّل كل منهما الآخر، أو يغيّر دوره، في اللحظة نفسها: يبقى مالك نشط', async () => {
    const company = await cid(), before = await prisma.user.findMany({ where: { companyId: company, active: true, role: { kind: 'OWNER' } }, select: { id: true } });
    const a = await account('OWNER'), b = await account('OWNER'), driverRole = await prisma.role.findFirstOrThrow({ where: { companyId: company, kind: 'STAFF' } });
    await prisma.user.updateMany({ where: { id: { in: before.map((x) => x.id) } }, data: { active: false } });
    try {
      const A = (await loadCtx(a.id))!, B = (await loadCtx(b.id))!;
      const left = () => prisma.user.count({ where: { companyId: company, active: true, role: { kind: 'OWNER' } } });
      expect((await codes([setUserActive(A, b.id, false, 'سباق'), setUserActive(B, a.id, false, 'سباق')])).filter((x) => x === 'OK').length).toBe(1);
      expect(await left()).toBe(1);
      await prisma.user.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { active: true } });
      const A2 = (await loadCtx(a.id))!, B2 = (await loadCtx(b.id))!;
      expect((await codes([updateUser(A2, b.id, { name: 'ب جديد', roleId: driverRole.id }), updateUser(B2, a.id, { name: 'أ جديد', roleId: driverRole.id })])).filter((x) => x === 'OK').length).toBe(1);
      expect(await left()).toBe(1);
    } finally {
      await prisma.user.updateMany({ where: { id: { in: [a.id, b.id] } }, data: { active: false } });
      await prisma.user.updateMany({ where: { id: { in: before.map((x) => x.id) } }, data: { active: true } });
    }
  });
});

describe('الفاتورة والبلاغ في اللحظة نفسها', () => {
  const ready = async () => {
    const i = await issueOn(), o = await ops(); await updateIssueDetails(o, i.id, { coverage: 'NOT_COVERED' });
    await decideEstimate(await owner(), (await addEstimate(o, i.id, 50000, 'تقدير')).id, true);
    return { i, o, bill: async () => createExpense(o, await spend({ vehicleId: i.vehicleId, total: 40000, categoryId: (await category('repair')).id, issueId: i.id })) };
  };
  it.each(['COVERED', 'CANCELLED'])('فاتورة إصلاح مع جعل البلاغ %s: يمر أحدهما فقط', async (what) => {
    for (let k = 0; k < 3; k++) {
      const { i, o, bill } = await ready(), stop = await stage('CANCELLED');
      const r = await Promise.allSettled([bill(), what === 'COVERED' ? updateIssueDetails(o, i.id, { coverage: 'COVERED' }) : changeStage(o, i.id, stop, 'إلغاء للاختبار')]);
      expect(r.filter((x) => x.status === 'fulfilled').length).toBe(1);
    }
  });
});

describe('تصحيح المصروف من صفحة قديمة', () => {
  it('لا يكتب فوق تصحيح أحدث، وبلا رقم نسخة يبقى كما كان للعملاء القدامى', async () => {
    const v = await freshVehicle(), o = await ops(), e = await createExpense(o, await spend({ vehicleId: v.id, total: 10000 }));
    const fix = async (total: number) => ({ ...(await spend({ vehicleId: v.id, total })), reason: 'تصحيح' });
    await correctExpense(o, e.id, await fix(90000), 0);
    await no(correctExpense(o, e.id, await fix(10000), 0), 'CONFLICT');
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).total).toBe(90000);
    await correctExpense(o, e.id, await fix(80000));
  });
});

describe('نسخ عملية الوقود الواحدة', () => {
  const rec = async (vehicleId: number, status: string, amount: number, link: { state?: string; to?: number } = {}) => {
    const c = await cid(), e = await prisma.expense.create({ data: { companyId: c, vehicleId, categoryId: (await category('fuel')).id, description: 'وقود', docDate: TODAY, serviceStart: TODAY, serviceEnd: TODAY, vatMode: 'INCLUSIVE', vatRateBp: 1500, net: amount, vat: 0, total: amount, status, source: 'FUEL_PROVIDER', createdById: (await ops()).user.id } });
    const f = await prisma.fuelTransaction.create({ data: { companyId: c, provider: 'PETROAPP', externalId: uid('f'), externalVehicleId: uid('x'), vehicleId, at: new Date(), amount, expenseId: e.id, conflictState: link.state ?? 'NONE', conflictWithId: link.to ?? null } });
    return { e, f };
  };
  it('ثلاث نسخ والمعتمدة بعيدة بخطوتين: لا تُعاد أي نسخة حتى تُرفض البقية', async () => {
    const v = await freshVehicle(), w = await owner();
    const a = await rec(v.id, 'REJECTED', 5000), b = await rec(v.id, 'REJECTED', 5100, { state: 'SAME', to: a.f.id }), c = await rec(v.id, 'PENDING', 5200, { state: 'SAME', to: a.f.id });
    await prisma.fuelTransaction.update({ where: { id: a.f.id }, data: { conflictState: 'SAME', conflictWithId: b.f.id } });
    await decideExpense(w, c.e.id, true);
    await no(reopenFuel(w, a.e.id, 'إعادة'), 'DUPLICATE'); await no(reopenFuel(w, b.e.id, 'إعادة'), 'DUPLICATE');
    await prisma.expense.update({ where: { id: c.e.id }, data: { status: 'REJECTED' } });
    await reopenFuel(w, a.e.id, 'كلها مرفوضة'); await decideExpense(w, a.e.id, true);
    await no(reopenFuel(w, b.e.id, 'إعادة'), 'DUPLICATE'); await no(reopenFuel(w, c.e.id, 'إعادة'), 'DUPLICATE');
    expect((await cost(v.id, TODAY, TODAY)).fuel).toBe(5000);
  });
});

describe('إيجار عقد أطول من ثلاث سنوات', () => {
  it('يُعدّ ويُعاد ويُصحّح بفترته نفسها، ولا يخرج عن مدة العقد', async () => {
    const v = await freshVehicle(), o = await ops(), w = await owner(), c = await contract([v.id], { startDate: '2022-01-01', endDate: '2026-12-31', pricingBasis: 'FIXED_PERIOD' });
    const e = await prepareRent(o, { contractId: c, vehicleId: v.id, serviceStart: '2022-01-01', serviceEnd: '2026-12-31', amount: 6000000, docDate: '2022-01-01' });
    await decideExpense(w, e.id, true); await returnForReview(w, e.id, 'مبلغ خاطئ');
    const i = { description: 'إيجار', docDate: '2022-01-01', serviceStart: '2022-01-01', serviceEnd: '2026-12-31', vatMode: 'INCLUSIVE' as const, vatRateBp: 1500, amount: 5000000, reason: 'المبلغ الصحيح' };
    await no(correctExpense(o, e.id, { ...i, serviceEnd: '2027-01-01' })); await correctExpense(o, e.id, i);
    expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).total).toBe(5000000);
  });
  it('مبلغ إيجار فوق الحد رسالته «أكبر من الحد» لا «مطلوب»', async () => { const v = await freshVehicle(); await no(contract([v.id], { vehicles: [{ vehicleId: v.id, rentAmount: MAX_AMOUNT + 1 }] }), 'AMOUNT_TOO_BIG'); });
});

describe('المرفقات: من يضيف ومتى', () => {
  it('البلاغ المغلق: المندوب لا يضيف، والمسؤول يضيف فاتورة الورشة', async () => {
    const { v, d } = await inCustody(), o = await ops(), i = await createIssue(d.ctx, { type: 'DAMAGE', description: 'ضرر للاختبار' }); expect(i.vehicleId).toBe(v.id);
    await assertCanAttach(d.ctx, 'issue', i.id);
    await prisma.issue.update({ where: { id: i.id }, data: { stageId: await stage('CLOSED') } });
    await no(assertCanAttach(d.ctx, 'issue', i.id), 'CLOSED'); await assertCanAttach(o, 'issue', i.id); await assertCanAttach(await owner(), 'issue', i.id);
  });
  it('التسوية والمصروف بعد القرار: للمالك فقط، ولو صدر القرار بين الفحص والحفظ', async () => {
    const v = await freshVehicle(), o = await ops(), w = await owner();
    const s = await createSettlement(o, { vehicleId: v.id, serviceStart: TODAY, serviceEnd: TODAY, amount: 400, kind: 'REFUND', source: 'مكتب', reason: 'خصم' }), e = await createExpense(o, await spend({ vehicleId: v.id, total: 1000 }));
    for (const [k, id] of [['settlement', s.id], ['expense', e.id]] as const) await assertCanAttach(o, k, id);
    await decideSettlement(w, s.id, true); await decideExpense(w, e.id, true);
    for (const [k, id] of [['settlement', s.id], ['expense', e.id]] as const) {
      await no(assertCanAttach(o, k, id), 'DECIDED'); await no(storeFiles(o, k, id, await png()), 'DECIDED');
      expect(await prisma.attachment.count({ where: { entity: k, entityId: id } })).toBe(0);
      await assertCanAttach(w, k, id);
    }
  });
});

describe('طلب التسليم', () => {
  it('رفض الطلب يلغي قراءته، فتُقبل القراءة الصحيحة الأقل منها', async () => {
    const { v, d, custodyId } = await inCustody(), o = await ops();
    await requestReturn(d.ctx, custodyId, { odometer: 1300, fuel: 50, notes: '' }, await png());
    await rejectReturn(o, custodyId, 'القراءة الصحيحة 1030');
    await requestReturn(d.ctx, custodyId, { odometer: 1030, fuel: 50, notes: '' });
    const rows = await prisma.odometerReading.findMany({ where: { vehicleId: v.id }, orderBy: { id: 'asc' } });
    expect(rows.map((r) => [r.value, r.supersededById == null])).toEqual([[1000, true], [1300, false], [1030, true]]);
  });
  it('القرار على الطلب المعروض فقط: طلب أحدث لا يُعتمد ولا يُرفض من صفحة قديمة', async () => {
    const { d, custodyId } = await inCustody(), o = await ops(), when = async () => (await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } })).returnRequestedAt!.toISOString();
    await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 90, notes: '' }); const old = await when();
    await rejectReturn(o, custodyId, 'صور ناقصة', old); await new Promise((r) => setTimeout(r, 5));
    await requestReturn(d.ctx, custodyId, { odometer: 1400, fuel: 5, notes: 'صدمة في الباب' });
    await no(approveReturn(o, custodyId, '', old), 'CONFLICT'); await no(rejectReturn(o, custodyId, 'سبب', old), 'CONFLICT');
    await approveReturn(o, custodyId, '', await when());
  });
  it('المسؤول يرى الصور مع مناسبتها، والمندوب لا يستخدم هذه القائمة', async () => {
    const { d, custodyId } = await inCustody(), o = await ops(), row = () => prisma.custody.findUniqueOrThrow({ where: { id: custodyId } });
    await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40, notes: '' }, await png());
    const seen = async () => ((await custodyPhotos(o, [await row()])).get(custodyId) ?? []).map((p) => p.phase);
    expect(await seen()).toEqual(['RETURN']);
    await rejectReturn(o, custodyId, 'غير واضحة'); expect(await seen()).toEqual(['EARLIER']);
    expect((await custodyPhotos(d.ctx, [await row()])).size).toBe(0);
  });
});

describe('إعادة إرسال النموذج بعد انقطاع', () => {
  it('البلاغ نفسه يرجع كما هو، والمعدّل يُبلَّغ صاحبه أن تعديله لم يُحفظ', async () => {
    const v = await freshVehicle(), o = await ops(), key = uid('k'), i = { vehicleId: v.id, type: 'BREAKDOWN', description: 'المكيف لا يبرد', clientKey: key };
    const a = await createIssue(o, i, await png()); expect((await createIssue(o, i, await png())).id).toBe(a.id);
    await no(createIssue(o, { ...i, unusable: true }, await png()), 'ALREADY_SAVED');
    await no(createIssue(o, i, [...(await png()), ...(await png())]), 'ALREADY_SAVED');
    expect(await prisma.issue.count({ where: { vehicleId: v.id } })).toBe(1);
  });
  it('والحادث كذلك', async () => {
    const v = await freshVehicle(), o = await ops(), i = { vehicleId: v.id, occurredAt: new Date(Date.now() - 3600_000), place: 'طريق الملك', description: 'احتكاك جانبي', clientKey: uid('k') };
    const a = await createAccident(o, i); expect((await createAccident(o, i)).id).toBe(a.id);
    await no(createAccident(o, { ...i, place: 'طريق آخر' }), 'ALREADY_SAVED');
  });
});

describe('حادث يُغلق أثناء الكتابة عليه', () => {
  it('ملاحظة أو تعديل أو بلاغ إصلاح مع الإغلاق: لا يُكتب شيء بعد الإغلاق', async () => {
    const o = await ops(), v = await freshVehicle();
    const acc = () => createAccident(o, { vehicleId: v.id, occurredAt: new Date(Date.now() - 3600_000), place: 'طريق الملك', description: 'احتكاك جانبي' });
    const ways = [(id: number) => addAccidentNote(o, id, 'ملاحظة'), (id: number) => updateAccident(o, id, { occurredAt: new Date(Date.now() - 7200_000), place: 'مكان آخر', description: 'وصف معدّل' }), (id: number) => createRepairIssue(o, id, { type: 'DAMAGE', description: 'إصلاح الباب' })];
    for (const w of ways) {
      const a = await acc(); await Promise.allSettled([changeAccidentStatus(o, a.id, 'CLOSED', 'انتهى'), w(a.id)]);
      const ev = await prisma.accidentEvent.findMany({ where: { accidentId: a.id }, orderBy: { id: 'asc' } }), shut = ev.findIndex((x) => x.toVal === 'CLOSED');
      expect(shut).toBeGreaterThan(0); expect(ev.length).toBe(shut + 1);
    }
  });
});

it('كل إجراء يُكتب في سجل النشاط له اسم بالعربية والإنجليزية', () => {
  const used = new Set<string>();
  (function walk(dir: string) {
    for (const f of readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, f.name);
      if (f.isDirectory()) walk(p); else if (/\.tsx?$/.test(f.name)) for (const m of readFileSync(p, 'utf8').matchAll(/action: ([^\n]*?), entity/g)) for (const x of m[1].matchAll(/'([a-z_]+\.[a-z_.]+)'/g)) used.add(x[1]);
    }
  })('src');
  expect(used.size).toBeGreaterThan(50);
  expect([...used].filter((a) => !AUDIT_ACTION[a])).toEqual([]);
});
