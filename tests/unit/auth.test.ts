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
});
