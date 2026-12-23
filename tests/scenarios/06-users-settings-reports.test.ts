import { describe, it, expect } from 'vitest';
import ExcelJS from 'exceljs';
import { prisma } from '@/lib/db';
import { checkLogin, loadCtx, normalizePhone, validatePassword } from '@/lib/auth';
import { changeOwnPassword, createUser, resetPassword, saveRole, setUserActive, updateUser } from '@/server/users';
import { saveCategory, saveSetting, saveStage } from '@/server/admin';
import { computeAlerts } from '@/server/alerts';
import { REPORT_TYPES, buildReport, canRunReport } from '@/server/reports';
import { reportToXlsx } from '@/server/exporters';
import { addManualReading } from '@/server/odometer';
import { createIssue } from '@/server/issues';
import { setOpStatus } from '@/server/vehicles';
import { addDays } from '@/lib/time';
import { TODAY, category, cid, contract, cost, freshDriver, freshVehicle, inCustody, no, ops, owner, paid, uid } from './kit';

let k = 0;
const phone = () => `059${String(Date.now() + ++k).slice(-7)}`;
const role = async (key: string) => (await prisma.role.findFirstOrThrow({ where: { companyId: await cid(), key } })).id;

describe('الدخول', () => {
  it.each<[string, string | null]>([['0501234567', '0501234567'], ['+966501234567', '0501234567'], ['00966 50 123 4567', '0501234567'], ['٠٥٠١٢٣٤٥٦٧', '0501234567'], ['501234567', '0501234567'], ['0411234567', null], ['05012345', null]])('الجوال «%s»', (s, v) => { expect(normalizePhone(s)).toBe(v); });
  it.each(['1234567', 'abcdefgh', '12345678', 'a1'])('كلمة مرور ضعيفة «%s» مرفوضة', async (p) => { await no(() => validatePassword(p)); });
  it('رقم غير مسجل وكلمة خاطئة يعطيان الرسالة نفسها', async () => { const d = await freshDriver(); const a = await no(checkLogin('0599999999', 'Wrong-1234', null), 'BAD_LOGIN'), b = await no(checkLogin(d.user.phone, 'Wrong-1234', null), 'BAD_LOGIN'); expect(a.ar).toBe(b.ar); });
  it('خمس محاولات خاطئة تقفل الرقم حتى مع الكلمة الصحيحة', async () => { const r = await createUser(await owner(), { name: 'مندوب', phone: phone(), roleId: await role('driver'), driverCode: uid('L-').slice(0, 20) }); for (let i = 0; i < 5; i++) await no(checkLogin(r.user.phone, 'Wrong-1234', null), 'BAD_LOGIN'); await no(checkLogin(r.user.phone, r.tempPassword, null), 'RATE_LIMIT'); });
  it('تعطيل الحساب ينهي جلسته فورًا', async () => { const d = await freshDriver(), u = await prisma.user.findUniqueOrThrow({ where: { id: d.user.id } }); expect(await loadCtx(u.id, u.sessionVersion)).not.toBeNull(); await setUserActive(await owner(), u.id, false, 'انتهى'); expect(await loadCtx(u.id, u.sessionVersion)).toBeNull(); });
  it('إعادة ضبط كلمة المرور تنهي الجلسات القديمة وتلزم التغيير', async () => { const u = await prisma.user.findUniqueOrThrow({ where: { id: (await freshDriver()).user.id } }), t = await resetPassword(await owner(), u.id); expect(await loadCtx(u.id, u.sessionVersion)).toBeNull(); expect((await prisma.user.findUniqueOrThrow({ where: { id: u.id } })).mustChangePassword).toBe(true); const c = (await loadCtx(u.id))!; await no(changeOwnPassword(c, 'غلط', 'New-pass-1')); await no(changeOwnPassword(c, t, t), /مختلفة/); await changeOwnPassword(c, t, 'New-pass-1'); });
});

describe('المستخدمون والأدوار', () => {
  const mk = async (o: object = {}) => createUser(await owner(), { name: 'مندوب جديد', phone: phone(), roleId: await role('driver'), driverCode: uid('U-').slice(0, 20), ...o });
  it('جوال مكرر ولو بصيغة دولية مرفوض', async () => { await no(mk({ phone: '+966500000001' }), /مسجل/); });
  it('مندوب بلا رقم أو برقم مكرر أو بحروف عربية مرفوض', async () => { await no(mk({ driverCode: '' })); await no(mk({ driverCode: 'D-1012' }), /مستخدم/); await no(mk({ driverCode: 'مندوب1' }), /إنجليزية/); });
  it('التعديل يلتزم بشروط الإنشاء نفسها', async () => { const w = await owner(), { user: u } = await mk(); await no(updateUser(w, u.id, { name: 'س'.repeat(81), roleId: u.roleId, driverCode: u.driverCode })); await no(updateUser(w, u.id, { name: 'مندوب', roleId: u.roleId, driverCode: 'رقم 1' }), /إنجليزية/); });
  it('المالك لا يعطّل نفسه ولا يغيّر دوره', async () => { const w = await owner(); await no(setUserActive(w, w.user.id, false, 'تجربة')); await no(updateUser(w, w.user.id, { name: 'المالك', roleId: await role('ops') }), 'FORBIDDEN'); });
  it('مندوب معه سيارة لا يُعطّل', async () => { const { d } = await inCustody(); await no(setUserActive(await owner(), d.user.id, false, 'انتهى'), /عهدة/); });
  it('مسؤول التشغيل لا ينشئ مالكًا', async () => { await no(createUser(await ops(), { name: 'محاولة', phone: phone(), roleId: await role('owner') })); });
  it('دور جديد لا يأخذ صلاحية غير معروفة، ولا يُنشأ دور مالك', async () => { const w = await owner(), r = await saveRole(w, { nameAr: 'محاسب', nameEn: uid('Acc'), kind: 'STAFF', permissions: ['costs.view', 'hack.all', 'driver.odometer'] }); expect(JSON.parse(r.permissions)).toEqual(['costs.view']); await no(saveRole(w, { nameAr: 'م', nameEn: 'o', kind: 'OWNER', permissions: [] }), 'FORBIDDEN'); });
});

describe('الإعدادات', () => {
  it.each([['odometer.maxDailyKm', 99], ['odometer.staleDays', 0], ['contracts.alertDaysDefault', 181], ['km.alertPercent', 101], ['vat.defaultRateBp', -1], ['tracking.staleMinutes', 4], ['odometer.maxDailyKm', 'abc'], ['vat.defaultRateBp', '']] as const)('«%s» = «%s» مرفوض', async (key, v) => { await no(saveSetting(await owner(), key, v)); });
  it('مرحلة الإغلاق والأنواع الأساسية لا تُخفى', async () => { const w = await owner(), s = await prisma.issueStage.findFirstOrThrow({ where: { companyId: w.user.companyId, kind: 'CLOSED' } }), f = await category('fuel'); await no(saveStage(w, { id: s.id, nameAr: s.nameAr, nameEn: s.nameEn, order: s.order, archived: true })); await no(saveCategory(w, { id: f.id, nameAr: f.nameAr, nameEn: f.nameEn, archived: true }), /أساسي/); });
});

describe('التنبيهات', () => {
  const mine = async (f: (a: { vehicleId: number | null; contractId?: number; kind: string }) => boolean, now?: Date) => (await computeAlerts(await cid(), now)).filter(f);
  it.each<[string, number, number]>([['بعد 30 يومًا: تنبيه', 30, 1], ['بعد 31 يومًا: لا تنبيه', 31, 0], ['ينتهي اليوم: تنبيه', 0, 1]])('عقد ينتهي %s', async (_n, d, count) => { const id = await contract([(await freshVehicle()).id], { startDate: '2026-01-01', endDate: addDays(TODAY, d), alertDays: 30 }); expect((await mine((a) => a.contractId === id && a.kind === 'CONTRACT_END')).length).toBe(count); });
  it('بلاغ «لا تصلح للاستخدام» ينبّه حتى يُتخذ قرار الحالة، والسيارة لا تتغير وحدها', async () => { const o = await ops(), { v, d } = await inCustody(), q = async () => (await mine((a) => a.vehicleId === v.id && a.kind === 'UNUSABLE')).length; await createIssue(d.ctx, { type: 'BREAKDOWN', description: 'لا تعمل إطلاقًا', unusable: true } as never); expect((await prisma.vehicle.findUniqueOrThrow({ where: { id: v.id } })).opStatus).toBe('ACTIVE'); expect(await q()).toBe(1); await setOpStatus(o, v.id, 'STOPPED', 'فحص'); expect(await q()).toBe(0); });
  it('حد الكيلومترات: 89٪ لا ينبه، و90٪ ينبه', async () => {
    const o = await ops(), v = await freshVehicle(), id = await contract([], { startDate: '2026-01-01', endDate: '2027-12-31', alertDays: 1, kmLimit: 1000, kmLimitScope: 'CONTRACT_TOTAL', vehicles: [{ vehicleId: v.id, rentAmount: 100, startOdometer: 1000 }] }), q = async () => (await mine((a) => a.contractId === id && a.kind === 'KM_LIMIT')).length;
    await addManualReading(o, v.id, 1890, ''); expect(await q()).toBe(0); await addManualReading(o, v.id, 1900, ''); expect(await q()).toBe(1);
  });
});

describe('التقارير والتصدير', () => {
  const xls = async (r: Awaited<ReturnType<typeof buildReport>>) => { const wb = new ExcelJS.Workbook(); await wb.xlsx.load((await reportToXlsx(r, 'ar', { company: '=cmd()', by: 'اختبار', at: 'الآن', isDemo: true })) as never); return wb.worksheets[0]; };
  it.each([...REPORT_TYPES])('تقرير «%s» يُبنى ويُصدّر، وصفوف Excel تساوي صفوف الشاشة', async (type) => { const r = await buildReport(await owner(), type, '2026-11-01', '2026-11-30', 'ar'), s = await xls(r); expect(r.rows.every((x) => x.length === r.columns.length)).toBe(true); r.rows.forEach((row, i) => { const c = row[0]; if (typeof c === 'string' && !/^[=+\-@]/.test(c)) expect(String(s.getRow(6 + i).getCell(1).value)).toBe(c); }); });
  it('تقرير التكلفة يساوي حساب السيارة نفسها بالهللة، وExcel يعرضه بالريال', async () => { const v = await freshVehicle(); await paid({ vehicleId: v.id, total: 12345, docDate: '2025-08-01', serviceStart: '2025-08-01', serviceEnd: '2025-08-01' }); const r = await buildReport(await owner(), 'costs', '2025-08-01', '2025-08-31', 'ar', [v.id]), i = r.columns.findIndex((c) => c.key === 'net'); expect(r.rows[0][i]).toBe((await cost(v.id, '2025-08-01', '2025-08-31')).net); expect((await xls(r)).getRow(6).getCell(i + 1).value).toBe(123.45); });
  it('نص يبدأ بمعادلة لا يعمل كمعادلة في Excel', async () => { const v = await freshVehicle(); await prisma.vehicle.update({ where: { id: v.id }, data: { plate: `=1+1${v.id}` } }); const s = await xls(await buildReport(await owner(), 'costs', '2025-08-01', '2025-08-31', 'ar', [v.id])); const c = s.getRow(6).getCell(2); expect(c.formula).toBeFalsy(); expect(String(c.value)).toMatch(/^'=/); });
  it('المندوب لا يشغّل أي تقرير', async () => { const { ctx } = await freshDriver(); for (const t of REPORT_TYPES) expect(canRunReport(ctx, t)).toBe(false); await no(buildReport(ctx, 'custody', '2026-11-01', '2026-11-30', 'ar'), 'FORBIDDEN'); });
});
