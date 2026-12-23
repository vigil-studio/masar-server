import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm, normalizePhone, hashPassword, tempPassword, validatePassword, verifyPassword } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { assertDemoAccountOpen } from '@/lib/online';
import { ALL_DRIVER, ALL_STAFF, effectivePerms, parsePerms, type Perm, type RoleKind } from '@/lib/perms';

/** هل يستطيع المنفّذ منح هذا الدور؟ لا يمنح أعلى مما يملك ولا يمنح دور مالك إلا المالك */
async function assertCanGrantRole(ctx: Ctx, roleId: number) {
  const role = await prisma.role.findFirst({ where: { id: roleId, companyId: ctx.user.companyId } });
  if (!role) throw new NotFoundError();
  if (ctx.kind === 'OWNER') return role;
  if (role.kind === 'OWNER') throw new ForbiddenError();
  if (role.kind === 'STAFF') {
    for (const p of effectivePerms(role.kind, role.permissions)) if (!ctx.perms.has(p)) throw new DomainError('لا يمكنك منح دور بصلاحيات أعلى من صلاحياتك.', 'You cannot grant a role with more permissions than you have.', 'FORBIDDEN');
  }
  return role;
}

async function ownerCount(companyId: number, excludeUserId?: number) {
  return prisma.user.count({ where: { companyId, active: true, role: { kind: 'OWNER' }, ...(excludeUserId ? { id: { not: excludeUserId } } : {}) } });
}

export async function createUser(ctx: Ctx, input: { name: string; phone: string; roleId: number; driverCode?: string | null }) {
  requirePerm(ctx, 'users.manage');
  const name = String(input.name ?? '').trim();
  if (name.length < 2 || name.length > 80) throw new DomainError('اكتب الاسم.', 'Enter the name.');
  const phone = normalizePhone(input.phone);
  if (!phone) throw new DomainError('رقم الجوال غير صحيح. الصيغة: 05XXXXXXXX', 'Invalid mobile number. Format: 05XXXXXXXX');
  const role = await assertCanGrantRole(ctx, input.roleId);
  const driverCode = input.driverCode?.trim() || null;
  if (role.kind === 'DRIVER' && !driverCode) throw new DomainError('رقم المندوب مطلوب للمطابقة مع تقارير الطلبات.', 'Driver ID is required for matching order reports.');
  if (driverCode && !/^[A-Za-z0-9-]{2,20}$/.test(driverCode)) throw new DomainError('رقم المندوب: حروف إنجليزية وأرقام فقط.', 'Driver ID: letters, digits and dashes only.');
  if (await prisma.user.findUnique({ where: { phone } })) throw new DomainError('رقم الجوال مسجل لمستخدم آخر.', 'This mobile number is already registered.');
  if (driverCode && (await prisma.user.findFirst({ where: { companyId: ctx.user.companyId, driverCode } }))) throw new DomainError('رقم المندوب مستخدم.', 'Driver ID already in use.');
  const temp = tempPassword();
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { companyId: ctx.user.companyId, roleId: role.id, name, phone, driverCode, passwordHash: await hashPassword(temp), mustChangePassword: true, createdById: ctx.user.id },
    });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'user.create', entity: 'user', entityId: u.id, after: { name, phone, role: role.nameAr, driverCode } });
    return u;
  });
  return { user, tempPassword: temp };
}

export async function updateUser(ctx: Ctx, id: number, input: { name: string; roleId: number; driverCode?: string | null }) {
  requirePerm(ctx, 'users.manage');
  const u = await prisma.user.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { role: true } });
  if (!u) throw new NotFoundError();
  assertDemoAccountOpen(u.phone);
  if (u.id === ctx.user.id && u.roleId !== input.roleId) throw new DomainError('لا يمكنك تغيير دورك بنفسك.', 'You cannot change your own role.', 'FORBIDDEN');
  if (ctx.kind !== 'OWNER' && u.role.kind === 'OWNER') throw new ForbiddenError();
  if (ctx.kind !== 'OWNER' && u.id !== ctx.user.id) await assertCanGrantRole(ctx, u.roleId); // لا يعدّل من هو أعلى منه
  const role = await assertCanGrantRole(ctx, input.roleId);
  if (u.role.kind === 'OWNER' && role.kind !== 'OWNER' && (await ownerCount(ctx.user.companyId, u.id)) === 0) {
    throw new DomainError('لا يمكن إزالة آخر مالك.', 'You cannot remove the last owner.');
  }
  const name = String(input.name ?? '').trim();
  if (name.length < 2 || name.length > 80) throw new DomainError('اكتب الاسم.', 'Enter the name.');
  const driverCode = input.driverCode?.trim() || null;
  if (role.kind === 'DRIVER' && !driverCode) throw new DomainError('رقم المندوب مطلوب.', 'Driver ID is required.');
  if (driverCode && driverCode !== u.driverCode && !/^[A-Za-z0-9-]{2,20}$/.test(driverCode)) throw new DomainError('رقم المندوب: حروف إنجليزية وأرقام فقط.', 'Driver ID: letters, digits and dashes only.');
  if (driverCode && driverCode !== u.driverCode && (await prisma.user.findFirst({ where: { companyId: ctx.user.companyId, driverCode } }))) throw new DomainError('رقم المندوب مستخدم.', 'Driver ID already in use.');
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { name, roleId: role.id, driverCode, sessionVersion: u.roleId !== role.id ? { increment: 1 } : undefined } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'user.update', entity: 'user', entityId: id, before: { name: u.name, role: u.role.nameAr, driverCode: u.driverCode }, after: { name, role: role.nameAr, driverCode } });
  });
}

export async function setUserActive(ctx: Ctx, id: number, active: boolean, reason: string) {
  requirePerm(ctx, 'users.manage');
  const u = await prisma.user.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { role: true } });
  if (!u) throw new NotFoundError();
  assertDemoAccountOpen(u.phone);
  if (u.id === ctx.user.id) throw new DomainError('لا يمكنك تعطيل حسابك.', 'You cannot deactivate your own account.');
  if (ctx.kind !== 'OWNER' && u.role.kind === 'OWNER') throw new ForbiddenError();
  if (ctx.kind !== 'OWNER') await assertCanGrantRole(ctx, u.roleId);
  if (!active && u.role.kind === 'OWNER' && (await ownerCount(ctx.user.companyId, u.id)) === 0) throw new DomainError('لا يمكن تعطيل آخر مالك.', 'You cannot deactivate the last owner.');
  if (!active) {
    const open = await prisma.custody.count({ where: { driverId: id, status: { in: ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'] } } });
    if (open) throw new DomainError('لدى المستخدم عهدة مفتوحة. أغلقها أولًا.', 'This user has an open custody. Close it first.');
  }
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { active, sessionVersion: { increment: 1 } } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: active ? 'user.activate' : 'user.deactivate', entity: 'user', entityId: id, before: { active: u.active }, after: { active }, reason });
  });
}

export async function resetPassword(ctx: Ctx, id: number) {
  requirePerm(ctx, 'users.manage');
  const u = await prisma.user.findFirst({ where: { id, companyId: ctx.user.companyId }, include: { role: true } });
  if (!u) throw new NotFoundError();
  if (ctx.kind !== 'OWNER' && u.role.kind === 'OWNER') throw new ForbiddenError();
  assertDemoAccountOpen(u.phone);
  if (ctx.kind !== 'OWNER' && u.id !== ctx.user.id) await assertCanGrantRole(ctx, u.roleId);
  const temp = tempPassword();
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { passwordHash: await hashPassword(temp), mustChangePassword: true, sessionVersion: { increment: 1 } } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'user.reset_password', entity: 'user', entityId: id });
  });
  return temp;
}

export async function changeOwnPassword(ctx: Ctx, current: string, next: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
  assertDemoAccountOpen(u.phone);
  if (!(await verifyPassword(current ?? '', u.passwordHash))) throw new DomainError('كلمة المرور الحالية غير صحيحة.', 'Current password is incorrect.');
  validatePassword(next);
  if (current === next) throw new DomainError('اختر كلمة مرور مختلفة.', 'Choose a different password.');
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.user.update({ where: { id: u.id }, data: { passwordHash: await hashPassword(next), mustChangePassword: false, sessionVersion: { increment: 1 } } });
    await audit(tx, { companyId: u.companyId, actorId: u.id, action: 'user.change_password', entity: 'user', entityId: u.id });
    return r;
  });
  return updated.sessionVersion;
}

export async function saveRole(ctx: Ctx, input: { id?: number; nameAr: string; nameEn: string; kind: RoleKind; permissions: string[] }) {
  requirePerm(ctx, 'roles.manage');
  if (input.kind === 'OWNER') throw new DomainError('دور المالك ثابت ولا يُنشأ من الإعدادات.', 'The owner role is fixed.', 'FORBIDDEN');
  if (input.kind !== 'STAFF' && input.kind !== 'DRIVER') throw new DomainError('نوع الدور غير صحيح.', 'Invalid role type.');
  const nameAr = input.nameAr?.trim(), nameEn = input.nameEn?.trim();
  if (!nameAr || !nameEn) throw new DomainError('اكتب اسم الدور بالعربية والإنجليزية.', 'Enter the role name in Arabic and English.');
  const allowed = (input.kind === 'DRIVER' ? ALL_DRIVER : ALL_STAFF) as string[];
  const perms = [...new Set(input.permissions)].filter((p) => allowed.includes(p)) as Perm[];
  if (ctx.kind !== 'OWNER' && input.kind === 'STAFF') {
    for (const p of perms) if (!ctx.perms.has(p)) throw new DomainError('لا يمكنك منح صلاحية لا تملكها.', 'You cannot grant a permission you do not have.', 'FORBIDDEN');
  }
  return prisma.$transaction(async (tx) => {
    if (input.id) {
      const r = await tx.role.findFirst({ where: { id: input.id, companyId: ctx.user.companyId } });
      if (!r) throw new NotFoundError();
      if (r.kind === 'OWNER') throw new DomainError('دور المالك ثابت.', 'The owner role is fixed.', 'FORBIDDEN');
      if (r.kind !== input.kind) throw new DomainError('لا يمكن تغيير نوع الدور بعد إنشائه.', 'Role type cannot change.');
      if (ctx.kind !== 'OWNER' && r.id === ctx.user.roleId) throw new DomainError('لا يمكنك تعديل صلاحيات دورك.', 'You cannot edit your own role.', 'FORBIDDEN');
      if (ctx.kind !== 'OWNER') for (const p of effectivePerms(r.kind, r.permissions)) if (!ctx.perms.has(p)) throw new ForbiddenError();
      const updated = await tx.role.update({ where: { id: r.id }, data: { nameAr, nameEn, permissions: JSON.stringify(perms) } });
      await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'role.update', entity: 'role', entityId: r.id, before: { nameAr: r.nameAr, permissions: parsePerms(r.permissions) }, after: { nameAr, permissions: perms } });
      return updated;
    }
    const created = await tx.role.create({ data: { companyId: ctx.user.companyId, nameAr, nameEn, kind: input.kind, permissions: JSON.stringify(perms) } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'role.create', entity: 'role', entityId: created.id, after: { nameAr, kind: input.kind, permissions: perms } });
    return created;
  });
}
