import { prisma, type Tx } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm, normalizePhone, hashPassword, tempPassword, throttle, validatePassword, verifyOrDummy, MAX_PASSWORD } from '@/lib/auth';
import { DomainError, ForbiddenError, NotFoundError } from '@/lib/errors';
import { assertDemoAccountOpen, DEMO_ACCOUNTS, isOnlineDemo } from '@/lib/online';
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

const OPEN_CUSTODY = ['PENDING_PICKUP', 'ACTIVE', 'RETURN_REQUESTED'];

/**
 * داخل المعاملة: يبقى مالك نشط واحد على الأقل، والمنفّذ نفسه ما زال نشطًا.
 * الفحص خارجها يسمح لمالكين أن يعطّل كل منهما الآخر في اللحظة نفسها، فلا يبقى من يعتمد أو يعيد مالكًا.
 */
async function assertOwnerRemains(tx: Tx, ctx: Ctx, leavingId: number, msg: DomainError) {
  const owners = await tx.user.findMany({ where: { companyId: ctx.user.companyId, active: true, role: { kind: 'OWNER' }, id: { not: leavingId } }, select: { id: true } });
  if (!owners.length) throw msg;
  if (ctx.kind === 'OWNER' && !owners.some((o) => o.id === ctx.user.id)) throw new ForbiddenError();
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
  const taken = await prisma.user.findUnique({ where: { phone }, select: { companyId: true } });
  // رقم مسجل في شركة أخرى: لا نؤكد وجوده هناك
  if (taken) throw taken.companyId === ctx.user.companyId ? new DomainError('رقم الجوال مسجل لمستخدم آخر.', 'This mobile number is already registered.') : new DomainError('لا يمكن استخدام هذا الرقم. تواصل مع الدعم.', 'This number cannot be used. Contact support.', 'PHONE_UNAVAILABLE');
  if (driverCode && (await prisma.user.findFirst({ where: { companyId: ctx.user.companyId, driverCode } }))) throw new DomainError('رقم المندوب مستخدم.', 'Driver ID already in use.');
  // التجزئة بطيئة عمدًا: تُحسب قبل المعاملة حتى لا تحجز طابور الكتابة
  const temp = tempPassword(), passwordHash = await hashPassword(temp);
  const user = await prisma.$transaction(async (tx) => {
    const u = await tx.user.create({
      data: { companyId: ctx.user.companyId, roleId: role.id, name, phone, driverCode, passwordHash, mustChangePassword: true, createdById: ctx.user.id },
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
  const name = String(input.name ?? '').trim();
  if (name.length < 2 || name.length > 80) throw new DomainError('اكتب الاسم.', 'Enter the name.');
  const driverCode = input.driverCode?.trim() || null;
  if (role.kind === 'DRIVER' && !driverCode) throw new DomainError('رقم المندوب مطلوب.', 'Driver ID is required.');
  const leavesDriving = u.role.kind === 'DRIVER' && role.kind !== 'DRIVER';
  if (driverCode && driverCode !== u.driverCode && !/^[A-Za-z0-9-]{2,20}$/.test(driverCode)) throw new DomainError('رقم المندوب: حروف إنجليزية وأرقام فقط.', 'Driver ID: letters, digits and dashes only.');
  if (driverCode && driverCode !== u.driverCode && (await prisma.user.findFirst({ where: { companyId: ctx.user.companyId, driverCode } }))) throw new DomainError('رقم المندوب مستخدم.', 'Driver ID already in use.');
  await prisma.$transaction(async (tx) => {
    if (u.role.kind === 'OWNER' && role.kind !== 'OWNER') await assertOwnerRemains(tx, ctx, u.id, new DomainError('لا يمكن إزالة آخر مالك.', 'You cannot remove the last owner.'));
    // مندوب عليه عهدة لا يُنقل إلى دور إداري: تبقى العهدة باسم من لا يستطيع تسليمها
    if (leavesDriving && (await tx.custody.count({ where: { driverId: id, status: { in: OPEN_CUSTODY } } }))) throw new DomainError('على المندوب عهدة مفتوحة. أغلقها قبل تغيير دوره.', 'This driver has an open custody. Close it before changing the role.', 'OPEN_CUSTODY');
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
  await prisma.$transaction(async (tx) => {
    if (!active && u.role.kind === 'OWNER') await assertOwnerRemains(tx, ctx, u.id, new DomainError('لا يمكن تعطيل آخر مالك.', 'You cannot deactivate the last owner.'));
    // داخل المعاملة: تعيين يُسجَّل في اللحظة نفسها لا يمر
    if (!active && (await tx.custody.count({ where: { driverId: id, status: { in: OPEN_CUSTODY } } }))) throw new DomainError('لدى المستخدم عهدة مفتوحة. أغلقها أولًا.', 'This user has an open custody. Close it first.');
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
  // كلمة مرورك تتغير من صفحة الحساب بكلمتك الحالية: إعادة التعيين لنفسك تتجاوز هذا الشرط بجلسة مفتوحة
  if (u.id === ctx.user.id) throw new DomainError('غيّر كلمة مرورك من صفحة «حسابي» بكلمتك الحالية.', 'Change your own password from My account, using your current password.', 'FORBIDDEN');
  if (ctx.kind !== 'OWNER') await assertCanGrantRole(ctx, u.roleId);
  const temp = tempPassword(), passwordHash = await hashPassword(temp);
  await prisma.$transaction(async (tx) => {
    await tx.user.update({ where: { id }, data: { passwordHash, mustChangePassword: true, sessionVersion: { increment: 1 } } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'user.reset_password', entity: 'user', entityId: id });
  });
  return temp;
}

export async function changeOwnPassword(ctx: Ctx, current: string, next: string) {
  const u = await prisma.user.findUniqueOrThrow({ where: { id: ctx.user.id } });
  assertDemoAccountOpen(u.phone);
  // حد محاولات لكلمة المرور الحالية: جلسة مسروقة مؤقتًا لا تخمّنها بلا حد ثم تستولي على الحساب
  const passed = await throttle(`pw:${u.id}`);
  if (typeof current !== 'string' || current.length > MAX_PASSWORD || !(await verifyOrDummy(current, u.passwordHash))) throw new DomainError('كلمة المرور الحالية غير صحيحة.', 'Current password is incorrect.');
  await passed();
  validatePassword(next);
  if (current === next) throw new DomainError('اختر كلمة مرور مختلفة.', 'Choose a different password.');
  const passwordHash = await hashPassword(next);
  const updated = await prisma.$transaction(async (tx) => {
    const r = await tx.user.update({ where: { id: u.id }, data: { passwordHash, mustChangePassword: false, sessionVersion: { increment: 1 } } });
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
      // صلاحيات المندوب لا يحملها موظف أبدًا، فالمقارنة تخص أدوار الموظفين فقط (كما عند الإنشاء)
      if (ctx.kind !== 'OWNER' && r.kind === 'STAFF') for (const p of effectivePerms(r.kind, r.permissions)) if (!ctx.perms.has(p)) throw new ForbiddenError();
      // نسخة العرض: دور عليه حساب مشترك لا يعدّله زائر، وإلا عطّل الحساب على بقية الزوار
      if (isOnlineDemo() && (await tx.user.count({ where: { roleId: r.id, phone: { in: DEMO_ACCOUNTS.map((a) => a.phone) } } }))) throw new DomainError('هذا دور حسابات نسخة العرض المشتركة، ولا يمكن تعديله. أنشئ دورًا جديدًا للتجربة.', 'This role belongs to the shared demo accounts and cannot be changed. Create a new role to try it.', 'FORBIDDEN');
      const updated = await tx.role.update({ where: { id: r.id }, data: { nameAr, nameEn, permissions: JSON.stringify(perms) } });
      await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'role.update', entity: 'role', entityId: r.id, before: { nameAr: r.nameAr, permissions: parsePerms(r.permissions) }, after: { nameAr, permissions: perms } });
      return updated;
    }
    const created = await tx.role.create({ data: { companyId: ctx.user.companyId, nameAr, nameEn, kind: input.kind, permissions: JSON.stringify(perms) } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'role.create', entity: 'role', entityId: created.id, after: { nameAr, kind: input.kind, permissions: perms } });
    return created;
  });
}
