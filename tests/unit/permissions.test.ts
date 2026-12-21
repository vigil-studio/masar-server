import { describe, it, expect } from 'vitest';
import { prisma } from '@/lib/db';
import { getIssueForCtx, createIssue, decideEstimate } from '@/server/issues';
import { decideExpense, decideSettlement } from '@/server/expenses';
import { saveRole, createUser, updateUser, setUserActive, resetPassword } from '@/server/users';
import { canAccessEntity } from '@/server/files';
import { canRunReport, buildReport } from '@/server/reports';
import { getVehicleForCtx } from '@/server/vehicles';
import { owner, ops, driver, vehicle, expectDomain } from './helpers';

describe('صلاحيات: المندوب يرى بياناته فقط', () => {
  it('لا يفتح بلاغ مندوب آخر حتى لو غيّر الرابط', async () => {
    const d12 = await driver('D-1012');
    const other = await prisma.issue.findFirstOrThrow({ where: { reporterId: { not: d12.user.id } } });
    await expectDomain(getIssueForCtx(d12, other.id), 'NOT_FOUND');
    const mine = await prisma.issue.findFirst({ where: { reporterId: d12.user.id } });
    if (mine) expect((await getIssueForCtx(d12, mine.id)).id).toBe(mine.id);
  });
  it('لا يفتح ملف سيارة ولا مرفقات عهدة مندوب آخر', async () => {
    const d12 = await driver('D-1012');
    const v15 = await vehicle('15');
    await expectDomain(getVehicleForCtx(d12, v15.id));
    const otherCustody = await prisma.custody.findFirstOrThrow({ where: { driverId: { not: d12.user.id } } });
    expect(await canAccessEntity(d12, 'custody', otherCustody.id)).toBe(false);
    expect(await canAccessEntity(d12, 'expense', 1)).toBe(false);
    expect(await canAccessEntity(d12, 'contract', 1)).toBe(false);
  });
  it('لا يرفع بلاغًا عن سيارة ليست بعهدته', async () => {
    const d12 = await driver('D-1012');
    const v19 = await vehicle('19');
    await expectDomain(createIssue(d12, { vehicleId: v19.id, type: 'OTHER', description: 'محاولة على سيارة أخرى' }));
  });
  it('لا يصدّر التقارير ولا يرى التكاليف', async () => {
    const d12 = await driver('D-1012');
    expect(canRunReport(d12, 'costs')).toBe(false);
    await expectDomain(buildReport(d12, 'costs', '2026-11-01', '2026-11-30', 'ar'), 'FORBIDDEN');
  });
});

describe('صلاحيات: مسؤول التشغيل لا يعتمد ولا يرفع صلاحياته', () => {
  it('لا يعتمد مصروفًا ولا تقديرًا ولا تسوية', async () => {
    const o = await ops();
    const e = await prisma.expense.findFirstOrThrow({ where: { status: 'PENDING' } });
    await expectDomain(decideExpense(o, e.id, true), 'FORBIDDEN');
    const est = await prisma.repairEstimate.findFirst({ where: { status: 'PENDING' } });
    if (est) await expectDomain(decideEstimate(o, est.id, true), 'FORBIDDEN');
    const s = await prisma.settlement.findFirstOrThrow({ where: { status: 'PENDING' } });
    await expectDomain(decideSettlement(o, s.id, true), 'FORBIDDEN');
  });
  it('لا يمنح صلاحية لا يملكها، ولا ينشئ دور مالك، ولا يعدّل دوره', async () => {
    const o = await ops();
    await expectDomain(saveRole(o, { nameAr: 'تجربة', nameEn: 'Try', kind: 'STAFF', permissions: ['vehicles.view', 'settings.manage'] }));
    await expectDomain(saveRole(o, { nameAr: 'مالك', nameEn: 'Owner2', kind: 'OWNER', permissions: [] }), 'FORBIDDEN');
    const myRole = await prisma.role.findUniqueOrThrow({ where: { id: o.user.roleId } });
    await expectDomain(saveRole(o, { id: myRole.id, nameAr: myRole.nameAr, nameEn: myRole.nameEn, kind: 'STAFF', permissions: ['audit.view'] }));
  });
  it('لا ينشئ مستخدمًا بدور المالك ولا يغيّر دوره بنفسه', async () => {
    const o = await ops();
    const ownerRole = await prisma.role.findFirstOrThrow({ where: { kind: 'OWNER' } });
    await expectDomain(createUser(o, { name: 'مالك مزيف', phone: '0599999001', roleId: ownerRole.id }), 'FORBIDDEN');
    await expectDomain(updateUser(o, o.user.id, { name: o.user.name, roleId: ownerRole.id }), 'FORBIDDEN');
  });
  it('لا يعطّل المالك', async () => {
    const o = await ops();
    const ow = await owner();
    await expectDomain(setUserActive(o, ow.user.id, false, 'تجربة'), 'FORBIDDEN');
  });
});

describe('آخر مالك وكلمات المرور', () => {
  it('لا يمكن تعطيل آخر مالك ولا تغيير دوره', async () => {
    const ow = await owner();
    await expectDomain(setUserActive(ow, ow.user.id, false, 'تجربة'));
    const opsRole = await prisma.role.findFirstOrThrow({ where: { kind: 'STAFF' } });
    await expectDomain(updateUser(ow, ow.user.id, { name: ow.user.name, roleId: opsRole.id }));
  });
  it('إعادة التعيين تنشئ كلمة مؤقتة وتنهي الجلسات ولا تكشف القديمة', async () => {
    const ow = await owner();
    const d = await prisma.user.findFirstOrThrow({ where: { driverCode: 'D-1021' } });
    const temp = await resetPassword(ow, d.id);
    const after = await prisma.user.findUniqueOrThrow({ where: { id: d.id } });
    expect(after.passwordHash).not.toBe(d.passwordHash);
    expect(after.passwordHash).not.toContain(temp);
    expect(after.mustChangePassword).toBe(true);
    expect(after.sessionVersion).toBe(d.sessionVersion + 1);
    const log = await prisma.auditLog.findFirstOrThrow({ where: { action: 'user.reset_password', entityId: d.id }, orderBy: { id: 'desc' } });
    expect(`${log.before}${log.after}`).not.toContain(temp);
    expect(`${log.before}${log.after}`).not.toMatch(/passwordHash/);
  });
});
