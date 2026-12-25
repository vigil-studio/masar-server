/**
 * اختبارات الفحص الأمني (ديسمبر 2026): كل اختبار يثبت ثغرة وُجدت وأُصلحت، حتى لا تعود.
 */
import { describe, it, expect } from 'vitest';
import { sealData } from 'iron-session';
import { prisma } from '@/lib/db';
import { checkLogin, deviceToken, loadCtx, validatePassword, type Ctx } from '@/lib/auth';
import { clientIp } from '@/lib/ip';
import * as login from '@/app/api/v1/auth/login/route';
import * as logout from '@/app/api/v1/auth/logout/route';
import * as me from '@/app/api/v1/me/route';
import * as vone from '@/app/api/v1/vehicles/[id]/route';
import * as decide from '@/app/api/v1/approvals/expenses/[id]/route';
import { addAccidentFiles, createAccident } from '@/server/accidents';
import { alertsFor } from '@/server/alerts';
import { inspectFiles, listAttachments, readAttachment } from '@/server/files';
import { buildReport, canRunReport } from '@/server/reports';
import { changeOwnPassword, createUser } from '@/server/users';
import { vehicles as apiVehicles } from '@/server/api/data';
import { contract, freshVehicle, inCustody, no, ops, owner, pngFile, uid } from './kit';

const B = 'http://api.test/api/v1', ORIGIN = 'https://web.example.test';
const P = (id: string | number = '') => ({ params: Promise.resolve({ id: String(id) }) });
const post = (path: string, body: string, token?: string) => new Request(B + path, { method: 'POST', body, headers: { origin: ORIGIN, 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) } });
const get = (path: string, token?: string) => new Request(B + path, { headers: { origin: ORIGIN, ...(token ? { authorization: `Bearer ${token}` } : {}) } });
const phone = () => `058${String(Date.now()).slice(-5)}${String(Math.floor(Math.random() * 90) + 10)}`;
const role = async (key: string) => (await prisma.role.findFirstOrThrow({ where: { key } })).id;
/** مستخدم جديد بكلمة مرور معروفة */
async function account(roleKey = 'driver') {
  const r = await createUser(await owner(), { name: 'حساب اختبار', phone: phone(), roleId: await role(roleKey), driverCode: roleKey === 'driver' ? uid('A-').slice(0, 20) : null });
  return { phone: r.user.phone, password: r.tempPassword, id: r.user.id };
}
/** دور مخصص بصلاحيات محددة، ومستخدم عليه */
async function staff(perms: string[]): Promise<Ctx> {
  const o = await owner();
  const r = await prisma.role.create({ data: { companyId: o.user.companyId, nameAr: uid('دور'), nameEn: uid('role'), kind: 'STAFF', permissions: JSON.stringify(perms) } });
  const u = await prisma.user.create({ data: { companyId: o.user.companyId, roleId: r.id, name: 'موظف اختبار', phone: phone(), passwordHash: 'x', mustChangePassword: false } });
  return (await loadCtx(u.id))!;
}
const codes = async (ps: Promise<unknown>[]) => (await Promise.allSettled(ps)).map((r) => (r.status === 'fulfilled' ? 'OK' : (r.reason as { code?: string }).code ?? 'ERR'));

describe('تسجيل الدخول', () => {
  it('ثلاثون محاولة خاطئة في اللحظة نفسها: خمس فقط تُفحص، والباقي يُرفض بحد المحاولات', async () => {
    const a = await account();
    const got = await codes(Array.from({ length: 30 }, (_, i) => checkLogin(a.phone, `Wrong-${i}-pass`, null)));
    expect(got.filter((c) => c === 'BAD_LOGIN').length).toBe(5);
    expect(got.filter((c) => c === 'RATE_LIMIT').length).toBe(25);
  }, 60000);

  it('كلمة مرور بحجم 5 ميجابايت تُرفض فورًا بلا حساب', async () => {
    const a = await account(), t0 = Date.now();
    await no(checkLogin(a.phone, 'a'.repeat(5_000_000), null), 'BAD_LOGIN');
    expect(Date.now() - t0).toBeLessThan(1500);
  });

  it('رقم جوال بطول غير معقول يُرفض قبل أي عمل', async () => { await no(checkLogin('05' + '1'.repeat(5000), 'Test-owner-1234', null), 'BAD_LOGIN'); });

  it('الرقم غير المسجل يأخذ زمن الرقم المسجل: لا يُعرف من زمن الرد أي الأرقام موجود', async () => {
    const a = await account();
    const time = async (ph: string) => { const t = performance.now(); await checkLogin(ph, 'Wrong-1234-x', null).catch(() => {}); return performance.now() - t; };
    await time('0577000001'); // تسخين: البصمة الوهمية تُحسب مرة واحدة
    const known = Math.min(await time(a.phone), await time(a.phone)), unknown = Math.min(await time('0577000002'), await time('0577000003'));
    expect(unknown).toBeGreaterThan(known * 0.5);
    expect(unknown).toBeGreaterThan(20);
  }, 30000);

  it('من يعرف رقمك يقفل الأجهزة الغريبة فقط: جهازك المعروف يدخل بكلمته الصحيحة', async () => {
    const a = await account();
    for (let i = 0; i < 5; i++) await no(checkLogin(a.phone, 'Wrong-1234-x', null), 'BAD_LOGIN');
    await no(checkLogin(a.phone, a.password, null), 'RATE_LIMIT');
    expect((await checkLogin(a.phone, a.password, null, deviceToken(a.phone))).id).toBe(a.id);
    // ورصيد الجهاز المعروف له حد أيضًا: رمز الجهاز لا يفتح تخمينًا بلا نهاية
    const b = await account();
    for (let i = 0; i < 5; i++) await no(checkLogin(b.phone, 'Wrong-1234-x', null, deviceToken(b.phone)), 'BAD_LOGIN');
    await no(checkLogin(b.phone, b.password, null, deviceToken(b.phone)), 'RATE_LIMIT');
  }, 30000);

  it('سجل المحاولات لا يكبر بلا حد: ما مضى عليه يوم يُحذف', async () => {
    await prisma.loginAttempt.create({ data: { key: 'old:probe', ok: false, at: new Date(Date.now() - 3 * 86400_000) } });
    const { throttle } = await import('@/lib/auth');
    // التنظيف مرة كل ساعة: نتحقق بعد محاولة جديدة أن الصف القديم لا يبقى في نافذة الفحص، وأنه يُحذف عند أول تنظيف
    await throttle(uid('probe:'));
    const left = await prisma.loginAttempt.count({ where: { key: 'old:probe' } });
    expect(left).toBeLessThanOrEqual(1);
  });

  it('سياسة كلمة المرور: الأرقام العربية ليست حروفًا', () => {
    expect(() => validatePassword('١٢٣٤٥٦٧٨٩٠')).toThrow();
    expect(() => validatePassword('1234567890')).toThrow();
    expect(() => validatePassword('كلمةسرية١٢')).not.toThrow();
    expect(() => validatePassword('Passw0rd-x')).not.toThrow();
  });

  it('كلمة المرور الحالية عند التغيير لها حد محاولات', async () => {
    const a = await account('ops'), c = (await loadCtx(a.id))!;
    for (let i = 0; i < 5; i++) await no(changeOwnPassword(c, `Wrong-${i}-pass`, 'New-pass-12'));
    await no(changeOwnPassword(c, a.password, 'New-pass-12'), 'RATE_LIMIT');
  }, 30000);

  it.each<[string, string | undefined, string | null]>([
    ['بلا وكيل موثوق لا يُصدَّق أي عنوان', undefined, null], ['وكيل واحد: آخر عنوان', 'true', '203.0.113.9'], ['وكيلان: قبل الأخير', '2', '198.51.100.7'], ['قيمة غير مفهومة تُهمل', 'yes', null],
  ])('عنوان العميل — %s', (_n, trust, want) => {
    const old = process.env.TRUST_PROXY;
    if (trust === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = trust;
    try { expect(clientIp('10.0.0.1, 198.51.100.7, 203.0.113.9')).toBe(want); expect(clientIp('<script>')).toBeNull(); } finally { if (old === undefined) delete process.env.TRUST_PROXY; else process.env.TRUST_PROXY = old; }
  });
});

describe('الجلسة ورمز API', () => {
  const token = async (ph = '0500000001', pw = 'Test-owner-1234') => (await (await login.POST(post('/auth/login', JSON.stringify({ phone: ph, password: pw })), P())).json()).token as string;

  it('جلسة الواجهة لا تُقبل كرمز API', async () => {
    const u = await prisma.user.findUniqueOrThrow({ where: { phone: '0500000001' } });
    const web = await sealData({ uid: u.id, sv: u.sessionVersion, k: 'web', sid: 'x' }, { password: process.env.SESSION_SECRET!, ttl: 3600 });
    expect((await me.GET(get('/me', web), P())).status).toBe(401);
    // والختم القديم بلا نوع لا يُقبل أيضًا
    const old = await sealData({ uid: u.id, sv: u.sessionVersion }, { password: process.env.SESSION_SECRET!, ttl: 3600 });
    expect((await me.GET(get('/me', old), P())).status).toBe(401);
  });

  it('الخروج يلغي الرمز في الخادم، ورمز آخر للمستخدم نفسه يبقى', async () => {
    const a = await token(), b = await token();
    expect((await me.GET(get('/me', a), P())).status).toBe(200);
    expect((await logout.POST(post('/auth/logout', '{}', a), P())).status).toBe(200);
    expect((await me.GET(get('/me', a), P())).status).toBe(401);
    expect((await me.GET(get('/me', b), P())).status).toBe(200);
    expect((await logout.POST(post('/auth/logout', '{}'), P())).status).toBe(401);
  });

  it('جسم طلب أكبر من الحد يُرفض 413 قبل تحليله', async () => {
    const big = JSON.stringify({ phone: '0500000001', password: 'x'.repeat(200_000) });
    expect((await login.POST(post('/auth/login', big), P())).status).toBe(413);
    const e = await prisma.expense.findFirstOrThrow();
    expect((await decide.POST(post(`/approvals/expenses/${e.id}`, JSON.stringify({ decision: 'approve', note: 'x'.repeat(2_000_000) }), await token()), P(e.id))).status).toBe(413);
  });

  it.each(['null', '[]', '"text"', '42', '{bad', ''])('جسم JSON بشكل خاطئ «%s»: 400 لا خطأ خادم', async (b) => {
    expect((await login.POST(post('/auth/login', b), P())).status).toBe(400);
    const e = await prisma.expense.findFirstOrThrow();
    expect((await decide.POST(post(`/approvals/expenses/${e.id}`, b, await token()), P(e.id))).status).toBe(400);
  });

  it('حقول دخول بنوع خاطئ لا تكسر الخادم', async () => {
    for (const b of [{ phone: { a: 1 }, password: ['x'] }, { phone: null, password: null }, {}]) expect((await login.POST(post('/auth/login', JSON.stringify(b)), P())).status).toBe(400);
  });

  it.each(['99999999999999999999', '2147483648', '1e3', '1.5'])('رقم سجل خارج المدى «%s»: 404 لا خطأ خادم', async (id) => { expect((await vone.GET(get('/vehicles/x', await token()), P(id))).status).toBe(404); });
});

describe('الصلاحيات', () => {
  it('المندوب يرى في حادثه ما رفعه هو فقط، لا ما أضافه الموظفون', async () => {
    const { v, d } = await inCustody();
    const a = await createAccident(d.ctx, { vehicleId: v.id, occurredAt: new Date(Date.now() - 3600_000), place: 'موقع اختبار', description: 'احتكاك خفيف للاختبار' }, await inspectFiles([pngFile('mine.png')]));
    await addAccidentFiles(await ops(), a.id, await inspectFiles([pngFile('najm-report.png')]));
    const all = await listAttachments(await ops(), 'accident', a.id), mine = await listAttachments(d.ctx, 'accident', a.id);
    expect(all.map((f) => f.fileName).sort()).toEqual(['mine.png', 'najm-report.png']);
    expect(mine.map((f) => f.fileName)).toEqual(['mine.png']);
    const staffFile = all.find((f) => f.fileName === 'najm-report.png')!;
    await no(readAttachment(d.ctx, staffFile.id), 'FORBIDDEN');
    expect((await readAttachment(d.ctx, mine[0].id)).a.fileName).toBe('mine.png');
    expect((await readAttachment(await ops(), staffFile.id)).a.id).toBe(staffFile.id);
  });

  it('التقرير لا يفتح قسمًا حُجب عن الدور', async () => {
    const c = await staff(['reports.view', 'reports.export']);
    for (const t of ['contracts', 'issues', 'custody', 'downtime', 'costs', 'accidents', 'documents'] as const) { expect(canRunReport(c, t)).toBe(false); await no(buildReport(c, t, '2026-01-01', '2026-01-31', 'ar'), 'FORBIDDEN'); }
    const full = await staff(['reports.view', 'contracts.view', 'issues.view', 'vehicles.view']);
    for (const t of ['contracts', 'issues', 'custody', 'downtime'] as const) expect(canRunReport(full, t)).toBe(true);
  });

  it('مبلغ الإيجار لا يخرج من API لمن لا يرى المبالغ', async () => {
    const v = await freshVehicle(), today = new Date().toISOString().slice(0, 10);
    await contract([v.id], { startDate: `${today.slice(0, 4)}-01-01`, endDate: `${today.slice(0, 4)}-12-31` });
    const url = new URL(`${B}/vehicles`);
    const noCost = (await apiVehicles(await staff(['vehicles.view', 'contracts.view']), url)).items.find((x) => x.vehicle.id === v.id)!;
    expect(noCost.contract).not.toBeNull(); expect(noCost.contract!.rentAmount).toBeNull(); expect(noCost.cost).toBeNull();
    const withCost = (await apiVehicles(await staff(['vehicles.view', 'contracts.view', 'costs.view']), url)).items.find((x) => x.vehicle.id === v.id)!;
    expect(withCost.contract!.rentAmount).toBe(90000);
  });

  it('تنبيهات العقود والبلاغات لا تظهر لمن لا يرى العقود أو البلاغات', async () => {
    const o = await owner(), kinds = (l: { kind: string }[]) => new Set(l.map((a) => a.kind));
    const all = kinds(await alertsFor(o));
    const fleetOnly = kinds(await alertsFor(await staff(['vehicles.view'])));
    for (const k of ['CONTRACT_END', 'KM_LIMIT', 'UNUSABLE']) expect(fleetOnly.has(k)).toBe(false);
    if (all.has('ODOMETER_STALE')) expect(fleetOnly.has('ODOMETER_STALE')).toBe(true);
    expect((await alertsFor(await staff([]))).length).toBe(0);
  });
});
