import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { checkLogin, deviceToken } from '@/lib/auth';

describe('login rate limits', () => {
  it('global failures slow down but never lock out correct credentials', async () => {
    await prisma.loginAttempt.createMany({ data: Array.from({ length: 210 }, () => ({ key: 'global', ok: false })) });
    const t0 = Date.now();
    const u = await checkLogin('0500000001', 'Test-owner-1234', null);
    expect(u.phone).toBe('0500000001');
    expect(Date.now() - t0).toBeGreaterThanOrEqual(2900);
    // محاولتان متوازيتان لا تختصران التأخير: تمران بالتسلسل
    const t1 = Date.now();
    await Promise.all([checkLogin('0500000001', 'Test-owner-1234', null), checkLogin('0500000002', 'Test-ops-1234', null)]);
    expect(Date.now() - t1).toBeGreaterThanOrEqual(5800);
    // جهاز معروف لهذا الرقم لا يدخل الطابور ولا يتأخر، حتى لو امتلأ الطابور
    const t2 = Date.now();
    const known = await checkLogin('0500000001', 'Test-owner-1234', null, deviceToken('0500000001'));
    expect(known.phone).toBe('0500000001');
    expect(Date.now() - t2).toBeLessThan(2500);
    // رمز جهاز لرقم آخر لا يُقبل لهذا الرقم
    const t3 = Date.now();
    await checkLogin('0500000002', 'Test-ops-1234', null, deviceToken('0500000001'));
    expect(Date.now() - t3).toBeGreaterThanOrEqual(2900);
    await prisma.loginAttempt.deleteMany({ where: { key: 'global' } });
  }, 40000);

  it('per-phone limit still blocks after 5 failures', async () => {
    for (let i = 0; i < 5; i++) await expect(checkLogin('0500000012', 'wrong-pass', null)).rejects.toMatchObject({ code: 'BAD_LOGIN' });
    await expect(checkLogin('0500000012', 'Test-D-1015-1234', null)).rejects.toMatchObject({ code: 'RATE_LIMIT' });
  });

  it('هجوم متزامن على أرقام كثيرة لا يمر كله من الحد العام', async () => {
    await prisma.loginAttempt.deleteMany({ where: { key: 'global' } });
    await prisma.loginAttempt.createMany({ data: Array.from({ length: 199 }, () => ({ key: 'global', ok: false })) });
    const r = await Promise.allSettled(Array.from({ length: 120 }, (_, i) => checkLogin(`05990${String(10000 + i)}`, 'wrong-pass', null)));
    const codes = r.map((x) => (x.status === 'rejected' ? (x.reason as { code?: string }).code : 'OK')), slowed = codes.filter((c) => c === 'RATE_LIMIT').length;
    expect(codes).not.toContain('OK');
    expect(slowed).toBeGreaterThanOrEqual(60); // الباقي: ما سُمح به فوق الحد، وما اتسع له الطابور البطيء
    await prisma.loginAttempt.deleteMany({ where: { key: 'global' } });
  }, 90000);

  it('دخول جماعي سليم لا يُبطأ ولا يُرفض', async () => {
    const t0 = Date.now();
    const r = await Promise.all(Array.from({ length: 30 }, () => checkLogin('0500000001', 'Test-owner-1234', null, deviceToken('0500000001'))));
    expect(r).toHaveLength(30); expect(Date.now() - t0).toBeLessThan(15000);
  }, 30000);

  it('فشل حفظ المحاولة لا يتركها محسوبة جارية، فلا يتجاوز الحد بعدها', async () => {
    const phone = '0599912345';
    await prisma.$executeRawUnsafe(`CREATE TRIGGER t_fail BEFORE INSERT ON "LoginAttempt" WHEN NEW."key" = 'phone:${phone}' BEGIN SELECT RAISE(ABORT, 'disk'); END`);
    try { for (let i = 0; i < 3; i++) await expect(checkLogin(phone, 'x', null)).rejects.not.toMatchObject({ code: 'BAD_LOGIN' }); } finally { await prisma.$executeRawUnsafe('DROP TRIGGER t_fail'); }
    const r = await Promise.allSettled(Array.from({ length: 12 }, () => checkLogin(phone, 'wrong-pass', null)));
    expect(r.filter((x) => (x as PromiseRejectedResult).reason?.code === 'BAD_LOGIN')).toHaveLength(5);
    await expect(checkLogin(phone, 'wrong-pass', null)).rejects.toMatchObject({ code: 'RATE_LIMIT', message: expect.stringContaining('15') });
  }, 30000);
});
