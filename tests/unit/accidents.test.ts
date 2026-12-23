import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { accidentExpenses, addAccidentNote, changeAccidentStatus, assignAccident, countAccidents, createAccident, createRepairIssue, getAccidentForCtx, listAccidents, sumExpenses, updateAccident } from '@/server/accidents';
import { createIssue } from '@/server/issues';
import { createExpense, decideExpense } from '@/server/expenses';
import { requestReturn, approveReturn, assignVehicle, confirmPickup } from '@/server/custody';
import { computeCosts } from '@/server/costs';
import { inspectFiles, readAttachment } from '@/server/files';
import { buildReport } from '@/server/reports';
import { todayRiyadh } from '@/lib/time';
import { category, driver, expectDomain, freshDriver, freshVehicle, inCustody, ops, owner, pdfFile, pngFile, spend } from './helpers';

const HOUR = 3600_000;
const base = (o: object = {}) => ({ occurredAt: new Date(Date.now() - HOUR), place: 'شارع تجريبي', description: 'وصف حادث للاختبار', ...o });

describe('الحوادث', () => {
  it('المندوب يسجل حادثًا لسيارته، وتُحفظ العهدة وقت الحادث وتبقى بعد انتقال السيارة', async () => {
    const o = await ops(), { v, d, custodyId } = await inCustody();
    const a = await createAccident(d.ctx, base({ vehicleId: v.id, unusable: true }), await inspectFiles([pngFile()]));
    expect(a).toMatchObject({ vehicleId: v.id, custodyId, driverId: d.user.id, status: 'NEW' });
    // التسجيل لا يغيّر حالة السيارة ولا العهدة ولا التكلفة
    expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v.id } })).opStatus).toBe('ACTIVE');
    expect((await prisma.custody.findUniqueOrThrow({ where: { id: custodyId } })).status).toBe('ACTIVE');
    expect(await prisma.expense.count({ where: { vehicleId: v.id } })).toBe(0);
    await requestReturn(d.ctx, custodyId, { odometer: 1100, fuel: 40, notes: '' }); await approveReturn(o, custodyId);
    const next = await freshDriver(), c2 = await assignVehicle(o, { vehicleId: v.id, driverId: next.user.id });
    await confirmPickup(next.ctx, c2.id, { odometer: 1100, fuel: 40, notes: '' });
    expect((await getAccidentForCtx(o, a.id)).driver?.id).toBe(d.user.id);
    // المندوب التالي لا يرى حادث من قبله
    await expectDomain(getAccidentForCtx(next.ctx, a.id), 'NOT_FOUND');
    expect(await countAccidents(next.ctx, {})).toBe(0);
    // المندوب السابق يسجل حادثًا وقع وقت عهدته حتى بعد تسليمها
    expect((await createAccident(d.ctx, base())).vehicleId).toBe(v.id);
    await expectDomain(createAccident(next.ctx, base({ occurredAt: new Date(Date.now() - 90 * 60_000) })), 'NO_CUSTODY');
  });

  it('مندوب لا يسجل ولا يرى ولا يفتح مرفقات حادث سيارة أخرى', async () => {
    const a = await inCustody(), b = await inCustody();
    await expectDomain(createAccident(b.d.ctx, base({ vehicleId: a.v.id })), 'FORBIDDEN');
    const x = await createAccident(a.d.ctx, base(), await inspectFiles([pdfFile()]));
    const f = await prisma.attachment.findFirstOrThrow({ where: { entity: 'accident', entityId: x.id } });
    expect((await readAttachment(a.d.ctx, f.id)).buf.length).toBeGreaterThan(100);
    await expectDomain(getAccidentForCtx(b.d.ctx, x.id), 'NOT_FOUND');
    await expectDomain(readAttachment(b.d.ctx, f.id), 'FORBIDDEN');
    await expectDomain(addAccidentNote(b.d.ctx, x.id, 'محاولة'), 'NOT_FOUND');
    await expectDomain(changeAccidentStatus(a.d.ctx, x.id, 'CLOSED', 'محاولة إغلاق'), 'FORBIDDEN');
    expect((await listAccidents(b.d.ctx, {}, { skip: 0, take: 50 })).length).toBe(0);
  });

  it('الحالات: السبب إلزامي للإغلاق وإعادة الفتح، والسجل محفوظ، والمغلق لا يُعدّل', async () => {
    const o = await ops(), v = await freshVehicle();
    const a = await createAccident(o, base({ vehicleId: v.id }));
    expect(a.custodyId).toBeNull();
    await expectDomain(changeAccidentStatus(o, a.id, 'CLOSED', ''));
    await expectDomain(changeAccidentStatus(o, a.id, 'WHATEVER'));
    await changeAccidentStatus(o, a.id, 'REVIEW'); await assignAccident(o, a.id, o.user.id); await changeAccidentStatus(o, a.id, 'FOLLOW_UP');
    await changeAccidentStatus(o, a.id, 'CLOSED', 'لا يحتاج إصلاحًا');
    const c = await getAccidentForCtx(o, a.id);
    expect(c.closeReason).toBe('لا يحتاج إصلاحًا'); expect(c.closedAt).not.toBeNull();
    await expectDomain(addAccidentNote(o, a.id, 'بعد الإغلاق'), 'CLOSED');
    await expectDomain(updateAccident(o, a.id, base()), 'CLOSED');
    await expectDomain(changeAccidentStatus(o, a.id, 'REVIEW', ''));
    await changeAccidentStatus(o, a.id, 'REVIEW', 'وصل تقرير جديد');
    const ev = await prisma.accidentEvent.findMany({ where: { accidentId: a.id }, orderBy: { id: 'asc' } });
    expect(ev.map((e) => e.kind)).toEqual(['CREATED', 'STATUS', 'ASSIGN', 'STATUS', 'STATUS', 'STATUS']);
    expect(ev.at(-2)!.note).toBe('لا يحتاج إصلاحًا');
    await expectDomain(assignAccident(o, a.id, (await driver('D-1012')).user.id));
  });

  it('بلاغ الإصلاح المرتبط: بلا تكرار للمرفقات أو التكلفة، والمصروف يُحسب مرة وبعد اعتماد المالك فقط', async () => {
    const o = await ops(), own = await owner(), v = await freshVehicle(), day = todayRiyadh();
    const a = await createAccident(o, base({ vehicleId: v.id }), await inspectFiles([pngFile('a.png'), pngFile('b.png')]));
    const i = await createRepairIssue(o, a.id, { type: 'DAMAGE', description: 'إصلاح المصد الأمامي' });
    expect(i.accidentId).toBe(a.id);
    await expectDomain(createRepairIssue(o, a.id, { type: 'DAMAGE', description: 'بلاغ ثانٍ مكرر' }), 'ALREADY_LINKED');
    expect(await prisma.attachment.count({ where: { entity: 'issue', entityId: i.id } })).toBe(0);
    expect(await prisma.attachment.count({ where: { entity: 'accident', entityId: a.id } })).toBe(2);
    const net = async () => (await computeCosts(o.user.companyId, day, day, [v.id])).get(v.id)!;
    const tow = await createExpense(o, await spend({ vehicleId: v.id, total: 35000, accidentId: a.id }));
    const fix = await createExpense(o, await spend({ vehicleId: v.id, total: 10000, issueId: i.id, accidentId: a.id, categoryId: (await category('other')).id }));
    expect((await net()).net).toBe(0);
    expect(sumExpenses(await accidentExpenses(o.user.companyId, [a.id]))).toEqual({ approved: 0, pending: 45000 });
    await expectDomain(changeAccidentStatus(o, a.id, 'CLOSED', 'إغلاق مبكر'), 'PENDING_EXPENSE');
    await expectDomain(decideExpense(o, tow.id, true), 'FORBIDDEN');
    await decideExpense(own, tow.id, true); await decideExpense(own, fix.id, true);
    const rows = await accidentExpenses(o.user.companyId, [a.id]);
    expect(rows.map((r) => r.id).sort()).toEqual([tow.id, fix.id].sort());
    expect(sumExpenses(rows)).toEqual({ approved: 45000, pending: 0 });
    expect((await net()).net).toBe(45000);
    await changeAccidentStatus(o, a.id, 'CLOSED', 'اكتمل الإصلاح');
  });

  it('تقرير الحوادث منفصل عن تقرير البلاغات', async () => {
    const o = await ops(), v = await freshVehicle(), day = todayRiyadh();
    const a = await createAccident(o, base({ vehicleId: v.id }));
    const only = await buildReport(o, 'issues', day, day, 'ar', [v.id]), acc = await buildReport(o, 'accidents', day, day, 'ar', [v.id]);
    expect(only.rows.length).toBe(0); expect(acc.rows.length).toBe(1);
    const i = await createRepairIssue(o, a.id, { type: 'DAMAGE', description: 'إصلاح الباب' });
    const again = await buildReport(o, 'issues', day, day, 'en', [v.id]);
    expect(again.rows.length).toBe(1);
    expect(JSON.stringify(again.rows[0])).toContain(String(i.number));
    expect((await buildReport(o, 'accidents', day, day, 'en', { vehicleIds: [v.id], status: 'CLOSED' })).rows.length).toBe(0);
    await expectDomain(createIssue(o, { vehicleId: v.id, type: 'ACCIDENT', description: 'النوع القديم مغلق' }));
  });

  it('الإرسال المكرر والمتزامن: رقم فريد لكل حادث وسجل واحد لنفس النموذج', async () => {
    const o = await ops(), v = await freshVehicle();
    const same = await Promise.all([1, 2, 3].map(() => createAccident(o, base({ vehicleId: v.id, clientKey: 'k-same' }))));
    expect(new Set(same.map((x) => x.id)).size).toBe(1);
    const many = await Promise.all([1, 2, 3, 4].map((n) => createAccident(o, base({ vehicleId: v.id, clientKey: `k-${n}` }))));
    expect(new Set(many.map((x) => x.number)).size).toBe(4);
    await expectDomain(createAccident(o, base({ vehicleId: v.id, occurredAt: new Date(Date.now() + HOUR) })));
    await expectDomain(createAccident(o, base({ vehicleId: v.id, place: '' })));
  });
});
