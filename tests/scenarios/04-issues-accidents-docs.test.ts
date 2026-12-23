import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { addEstimate, assignIssue, changeStage, createIssue, decideEstimate, updateIssueDetails } from '@/server/issues';
import { addAccidentFiles, addAccidentNote, assignAccident, changeAccidentStatus, createAccident, createRepairIssue, getAccidentForCtx, updateAccident } from '@/server/accidents';
import { createExpense, decideExpense } from '@/server/expenses';
import { documentRows, uploadDocument } from '@/server/documents';
import { MAX_FILE, inspectFiles, readAttachment } from '@/server/files';
import { addDays } from '@/lib/time';
import { TODAY, at, back, category, cost, freshDriver, freshVehicle, inCustody, issueOn, no, ops, owner, pair, pdfFile, pngFile, spend, stage } from './kit';

describe('بلاغات الأعطال', () => {
  it.each<[string, object]>([['نوع غير معروف', { type: 'X' }], ['وصف قصير', { description: 'عطل' }], ['سيارة غير موجودة', { vehicleId: 999999 }]])('مرفوض: %s', async (_n, bad) => { await no(createIssue(await ops(), { vehicleId: (await freshVehicle()).id, type: 'BREAKDOWN', description: 'عطل للاختبار', ...bad })); });
  it('مندوب بلا سيارة لا يرفع بلاغًا', async () => { await no(createIssue((await freshDriver()).ctx, { type: 'BREAKDOWN', description: 'عطل للاختبار' } as never)); });
  it('بلاغ المندوب يرتبط بسيارته وعهدته تلقائيًا', async () => { const { v, d, custodyId } = await inCustody(); expect(await createIssue(d.ctx, { type: 'TIRES', description: 'إطار يحتاج تبديل' } as never)).toMatchObject({ vehicleId: v.id, custodyId }); });
  it('المندوب لا يغيّر مرحلة البلاغ', async () => { const { d } = await inCustody(), i = await createIssue(d.ctx, { type: 'TIRES', description: 'إطار يحتاج تبديل' } as never); await no(changeStage(d.ctx, i.id, await stage('CLOSED')), 'FORBIDDEN'); });
  it('الإلغاء بلا سبب مرفوض، والمغلق لا يتحرك', async () => { const o = await ops(), i = await issueOn(); await no(changeStage(o, i.id, await stage('CANCELLED')), /سبب/); await changeStage(o, i.id, await stage('CLOSED')); await no(changeStage(o, i.id, await stage('WORKING')), /مغلق/); });
  it('لا يُسند لمندوب', async () => { await no(assignIssue(await ops(), (await issueOn()).id, (await freshDriver()).user.id), /مخوّل/); });
  it.each(['2026-13-45', '2026-02-30', '12/01/2026'])('موعد إنجاز غير موجود «%s» مرفوض', async (expectedAt) => { await no(updateIssueDetails(await ops(), (await issueOn()).id, { coverage: 'UNDECIDED', expectedAt })); });
});

describe('تقدير الإصلاح والفاتورة', () => {
  const approved = async (amount = 50000) => { const v = await freshVehicle(), i = await issueOn(v.id), e = await addEstimate(await ops(), i.id, amount); await decideEstimate(await owner(), e.id, true); return { v, i }; };
  const bill = async (v: number, i: number, total: number) => createExpense(await ops(), await spend({ vehicleId: v, total, issueId: i, categoryId: (await category('repair')).id }));
  it('تقدير صفر أو سالب مرفوض', async () => { const o = await ops(), i = await issueOn(); await no(addEstimate(o, i.id, 0)); await no(addEstimate(o, i.id, -5)); });
  it('لا تقدير ثانٍ قبل قرار الأول', async () => { const o = await ops(), i = await issueOn(); await addEstimate(o, i.id, 100); await no(addEstimate(o, i.id, 200), /بانتظار/); });
  it('الإصلاح المشمول بالعقد لا يقبل تقديرًا', async () => { const o = await ops(), i = await issueOn(); await updateIssueDetails(o, i.id, { coverage: 'COVERED' }); await no(addEstimate(o, i.id, 100), /مشمول/); });
  it('التشغيل لا يعتمد التقدير، ورفض المالك يحتاج سببًا', async () => { const i = await issueOn(), e = await addEstimate(await ops(), i.id, 100); await no(decideEstimate(await ops(), e.id, true), 'FORBIDDEN'); await no(decideEstimate(await owner(), e.id, false), /سبب/); });
  it('بلاغ مغلق لا يقبل تقديرًا جديدًا', async () => { const o = await ops(), i = await issueOn(); await changeStage(o, i.id, await stage('CLOSED')); await no(addEstimate(o, i.id, 100), /مغلق/); });
  it('لا يُغلق ولا يُلغى بلاغ وتقديره ينتظر المالك', async () => { const o = await ops(), i = await issueOn(); await addEstimate(o, i.id, 100); await no(changeStage(o, i.id, await stage('CLOSED')), /المالك/); await no(changeStage(o, i.id, await stage('CANCELLED'), 'خطأ'), /المالك/); });
  it('فاتورة بلا تقدير معتمد مرفوضة', async () => { const v = await freshVehicle(), i = await issueOn(v.id); await no(bill(v.id, i.id, 100), /تقدير/); });
  it('فاتورة لسيارة غير سيارة البلاغ مرفوضة', async () => { const { i } = await approved(); await no(bill((await freshVehicle()).id, i.id, 100), /تطابق/); });
  it('فاتورة على بلاغ ملغى مرفوضة', async () => { const { v, i } = await approved(); await changeStage(await ops(), i.id, await stage('CANCELLED'), 'لا حاجة'); await no(bill(v.id, i.id, 100), /ملغى/); });
  it('فاتورة ثانية للبلاغ مرفوضة', async () => { const { v, i } = await approved(); await bill(v.id, i.id, 40000); await no(bill(v.id, i.id, 100), /فاتورة/); });
  it('فاتورة أعلى من التقدير لا تُعتمد إلا بموافقة صريحة، ثم تُحسب إصلاحًا', async () => {
    const w = await owner(), { v, i } = await approved(), e = await bill(v.id, i.id, 60000); await no(decideExpense(w, e.id, true)); expect((await prisma.expense.findUniqueOrThrow({ where: { id: e.id } })).overrun).toBe(true);
    await decideExpense(w, e.id, true, undefined, true); expect((await cost(v.id, e.serviceStart, e.serviceEnd)).repair).toBe(60000);
  });
  it('فاتورة تساوي التقدير ليست تجاوزًا', async () => { const { v, i } = await approved(); expect((await bill(v.id, i.id, 50000)).overrun).toBe(false); });
});

const acc = (o: object = {}) => ({ occurredAt: new Date(Date.now() - 3600_000), place: 'حي تجريبي', description: 'احتكاك بسيط في الموقف', ...o });
describe('الحوادث', () => {
  const one = async () => { const v = await freshVehicle(); return { v, a: await createAccident(await ops(), acc({ vehicleId: v.id })) }; };
  it.each<[string, object]>([['في المستقبل', { occurredAt: new Date(Date.now() + 3600_000) }], ['سنة 1999', { occurredAt: new Date('1999-01-01') }], ['بلا وقت', { occurredAt: null }], ['مكان من حرفين', { place: 'حي' }], ['وصف قصير', { description: 'صدم' }], ['بلا سيارة', { vehicleId: null }]])('مرفوض: %s', async (_n, bad) => { await no(createAccident(await ops(), acc({ vehicleId: (await freshVehicle()).id, ...bad }) as never)); });
  it('ينسب لمن كانت السيارة معه وقت الحادث، لا لمن يحملها الآن', async () => {
    const { v, d } = await pair(at(back(10), 8), at(back(5), 8)), now = await freshDriver(); await prisma.custody.create({ data: { vehicleId: v.id, driverId: now.user.id, status: 'ACTIVE', assignedById: (await ops()).user.id, startAt: at(back(5), 9) } });
    expect((await createAccident(await ops(), acc({ vehicleId: v.id, occurredAt: at(back(7), 12) }))).driverId).toBe(d.user.id); expect((await createAccident(await ops(), acc({ vehicleId: v.id }))).driverId).toBe(now.user.id);
  });
  it('حادث وقت لا عهدة فيه يُسجّل بلا مندوب', async () => { expect((await one()).a.driverId).toBeNull(); });
  it('المندوب لا يسجّل حادثًا قبل استلامه السيارة', async () => { const { d } = await pair(at(back(2), 8)); await no(createAccident(d.ctx, acc({ occurredAt: at(back(3), 8) })), /عهدتك/); });
  it('ضغط الإرسال مرتين (أو انقطاع الشبكة) ينشئ حادثًا واحدًا', async () => { const o = await ops(), i = acc({ vehicleId: (await freshVehicle()).id, clientKey: `k${Date.now()}` }); const r = await Promise.all([createAccident(o, i), createAccident(o, i), createAccident(o, i)]); expect(new Set(r.map((x) => x.id)).size).toBe(1); });
  it('عشرة حوادث معًا تأخذ أرقامًا متسلسلة بلا تكرار', async () => { const o = await ops(), v = await freshVehicle(), r = []; for (let k = 0; k < 2; k++) r.push(...(await Promise.all(Array.from({ length: 5 }, () => createAccident(o, acc({ vehicleId: v.id })))))); expect(new Set(r.map((x) => x.number)).size).toBe(10); });
  it('تعديل الوقت يعيد تحديد المندوب', async () => { const o = await ops(), { v, d } = await pair(at(back(10), 8), at(back(5), 8)), a = await createAccident(o, acc({ vehicleId: v.id })); expect(a.driverId).toBeNull(); await updateAccident(o, a.id, acc({ occurredAt: at(back(6), 12) })); expect((await getAccidentForCtx(o, a.id)).driverId).toBe(d.user.id); });
  it('الإغلاق وإعادة الفتح يحتاجان سببًا، ولا عودة إلى «جديد»', async () => { const o = await ops(), { a } = await one(); await no(changeAccidentStatus(o, a.id, 'CLOSED'), /سبب/); await changeAccidentStatus(o, a.id, 'CLOSED', 'انتهى'); await no(changeAccidentStatus(o, a.id, 'REVIEW'), /سبب/); await changeAccidentStatus(o, a.id, 'REVIEW', 'مستند جديد'); await no(changeAccidentStatus(o, a.id, 'NEW')); });
  it('المغلق لا يقبل ملاحظة ولا ملفًا ولا تعديلًا ولا إسنادًا', async () => { const o = await ops(), { a } = await one(); await changeAccidentStatus(o, a.id, 'CLOSED', 'انتهى'); await no(addAccidentNote(o, a.id, 'ملاحظة'), 'CLOSED'); await no(addAccidentFiles(o, a.id, await inspectFiles([pngFile()])), 'CLOSED'); await no(updateAccident(o, a.id, acc()), 'CLOSED'); await no(assignAccident(o, a.id, o.user.id), 'CLOSED'); });
  it('لا يُغلق وعليه مصروف ينتظر المالك', async () => { const o = await ops(), { v, a } = await one(), e = await createExpense(o, await spend({ vehicleId: v.id, total: 9000, accidentId: a.id })); await no(changeAccidentStatus(o, a.id, 'CLOSED', 'انتهى'), /المالك/); await decideExpense(await owner(), e.id, true); await changeAccidentStatus(o, a.id, 'CLOSED', 'انتهى'); });
  it('بلاغ إصلاح واحد فقط لكل حادث', async () => { const o = await ops(), { a } = await one(), i = { type: 'DAMAGE', description: 'إصلاح الصدام الأمامي' }; await createRepairIssue(o, a.id, i); await no(createRepairIssue(o, a.id, i), /مرتبط/); });
  it('مندوب آخر لا يرى الحادث ولا ملفه', async () => { const { d } = await inCustody(), a = await createAccident(d.ctx, acc({ occurredAt: new Date() }), await inspectFiles([pngFile()])), other = await freshDriver(); await no(getAccidentForCtx(other.ctx, a.id), 'NOT_FOUND'); const f = await prisma.attachment.findFirstOrThrow({ where: { entity: 'accident', entityId: a.id } }); await no(readAttachment(other.ctx, f.id), 'FORBIDDEN'); expect((await readAttachment(d.ctx, f.id)).buf.length).toBe(f.size); });
});

describe('الوثائق والملفات', () => {
  const up = async (vehicleId: number, o: object = {}) => uploadDocument(await ops(), { vehicleId, type: 'INSURANCE', ...o }, await inspectFiles([pdfFile('د.pdf')], { documents: true }));
  it.each<[string, object]>([['نوع غير معروف', { type: 'PASSPORT' }], ['سيارة غير موجودة', { vehicleId: 999999 }], ['انتهاء قبل الإصدار', { issueDate: '2026-05-01', issueCalendar: 'GREGORIAN', expiryDate: '2026-04-01', expiryCalendar: 'GREGORIAN' }], ['تاريخ غير موجود', { expiryDate: '2026-02-30', expiryCalendar: 'GREGORIAN' }]])('مرفوض: %s', async (_n, bad) => { await no(up((await freshVehicle()).id, bad)); });
  it.each<[string, number, string, number]>([['أمس', -1, 'EXPIRED', -1], ['اليوم', 0, 'EXPIRING', 0], ['بعد 30 يومًا', 30, 'EXPIRING', 30], ['بعد 31 يومًا', 31, 'VALID', 31]])('تنتهي %s', async (_n, k, status, daysLeft) => { const v = await freshVehicle(); await up(v.id, { expiryDate: addDays(TODAY, k), expiryCalendar: 'GREGORIAN' }); expect((await documentRows(await ops(), { vehicleId: v.id, type: 'INSURANCE' }))[0]).toMatchObject({ status, daysLeft }); });
  it('رفعان متزامنان: نسخة سارية واحدة', async () => { const v = await freshVehicle(); await Promise.allSettled([up(v.id), up(v.id), up(v.id)]); expect(await prisma.vehicleDocument.count({ where: { vehicleId: v.id, isCurrent: true } })).toBe(1); });
  it('المندوب لا يرفع وثيقة', async () => { const { v, d } = await inCustody(); await no(uploadDocument(d.ctx, { vehicleId: v.id, type: 'INSURANCE' }, await inspectFiles([pdfFile('x.pdf')])), 'FORBIDDEN'); });
  it('ملف تنفيذي باسم PDF مرفوض من محتواه', async () => { await no(inspectFiles([new File([Buffer.from('MZ\x90\x00' + 'x'.repeat(200))], 'تأمين.pdf')]), /نوع الملف/); });
  it('ملف أكبر من 8 ميجا مرفوض، وسبعة ملفات مرفوضة', async () => { await no(inspectFiles([new File([Buffer.alloc(MAX_FILE + 1)], 'x.png')]), 'FILE_TOO_LARGE'); await no(inspectFiles(Array.from({ length: 7 }, () => pngFile())), /6/); });
  it('اسم ملف يحاول الخروج من المجلد يُنظّف', async () => { const [f] = await inspectFiles([pngFile('../../../etc/passwd.png')]); expect(f.name).not.toMatch(/[\\/]/); });
});
