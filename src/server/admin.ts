import 'server-only';
import { prisma } from '@/lib/db';
import { audit } from '@/lib/audit';
import { type Ctx, requirePerm } from '@/lib/auth';
import { DomainError, NotFoundError } from '@/lib/errors';
import { SETTING_DEFAULTS, getSetting, type SettingKey } from '@/lib/settings';

const NUM_LIMITS: Partial<Record<SettingKey, [number, number]>> = {
  'odometer.maxDailyKm': [100, 5000], 'odometer.staleDays': [1, 60], 'contracts.alertDaysDefault': [1, 180], 'km.alertPercent': [50, 100], 'vat.defaultRateBp': [0, 5000],
  'documents.alertDays.OPERATION_CARD': [1, 180], 'documents.alertDays.INSURANCE': [1, 180], 'documents.alertDays.PERIODIC_INSPECTION': [1, 180], 'documents.alertDays.VEHICLE_LICENSE': [1, 180],
  'tracking.staleMinutes': [5, 1440], 'fuel.conflictMinutes': [5, 1440],
};

export async function saveSetting(ctx: Ctx, key: SettingKey, value: unknown) {
  requirePerm(ctx, 'settings.manage');
  if (!Object.hasOwn(SETTING_DEFAULTS, key)) throw new NotFoundError(); // لا مفاتيح موروثة مثل toString
  const def = SETTING_DEFAULTS[key] as unknown;
  let v: unknown;
  if (typeof def === 'number') {
    const n = value == null || String(value).trim() === '' ? NaN : Number(value), lim = NUM_LIMITS[key];
    if (!Number.isInteger(n) || (lim && (n < lim[0] || n > lim[1]))) throw new DomainError(`قيمة غير مقبولة${lim ? ` (المسموح ${lim[0]}–${lim[1]})` : ''}.`, `Invalid value${lim ? ` (allowed ${lim[0]}–${lim[1]})` : ''}.`);
    v = n;
  } else {
    const o = value as Record<string, unknown>;
    v = Object.fromEntries(Object.keys(def as object).map((k) => [k, !!o?.[k]]));
  }
  const before = await getSetting(ctx.user.companyId, key);
  await prisma.$transaction(async (tx) => {
    await tx.setting.upsert({ where: { companyId_key: { companyId: ctx.user.companyId, key } }, create: { companyId: ctx.user.companyId, key, value: JSON.stringify(v) }, update: { value: JSON.stringify(v) } });
    await audit(tx, { companyId: ctx.user.companyId, actorId: ctx.user.id, action: 'settings.update', entity: 'Setting', before: { key, value: before }, after: { key, value: v } });
  });
}

/** تعديل أسماء المراحل وترتيبها؛ «النوع» (مفتوح/قيد العمل/مغلق/ملغى) ثابت للحفاظ على معنى الإغلاق والإلغاء */
export async function saveStage(ctx: Ctx, input: { id?: number; nameAr: string; nameEn: string; order: number; archived?: boolean }) {
  requirePerm(ctx, 'settings.manage');
  const cid = ctx.user.companyId;
  const nameAr = input.nameAr.trim(), nameEn = input.nameEn.trim();
  if (!nameAr || !nameEn) throw new DomainError('الاسم بالعربي والإنجليزي مطلوب.', 'Arabic and English names are required.');
  if (!Number.isInteger(input.order)) throw new DomainError('الترتيب غير صحيح.', 'Invalid order.');
  await prisma.$transaction(async (tx) => {
    if (input.id) {
      const s = await tx.issueStage.findFirst({ where: { id: input.id, companyId: cid } });
      if (!s) throw new NotFoundError();
      if (input.archived && s.kind !== 'WORKING') throw new DomainError('لا يمكن إخفاء مرحلة البداية أو الإغلاق أو الإلغاء.', 'The opening, closing and cancelled stages cannot be hidden.');
      if (input.archived && (await tx.issue.count({ where: { stageId: s.id } })) > 0) throw new DomainError('لا يمكن إخفاء مرحلة عليها بلاغات حالية.', 'A stage with current issues cannot be hidden.');
      const after = await tx.issueStage.update({ where: { id: s.id }, data: { nameAr, nameEn, order: input.order, archived: !!input.archived } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'stage.update', entity: 'IssueStage', entityId: s.id, before: s, after });
    } else {
      const s = await tx.issueStage.create({ data: { companyId: cid, nameAr, nameEn, order: input.order, kind: 'WORKING' } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'stage.create', entity: 'IssueStage', entityId: s.id, after: s });
    }
  });
}

export async function saveCategory(ctx: Ctx, input: { id?: number; nameAr: string; nameEn: string; archived?: boolean }) {
  requirePerm(ctx, 'settings.manage');
  const cid = ctx.user.companyId;
  const nameAr = input.nameAr.trim(), nameEn = input.nameEn.trim();
  if (!nameAr || !nameEn) throw new DomainError('الاسم بالعربي والإنجليزي مطلوب.', 'Arabic and English names are required.');
  await prisma.$transaction(async (tx) => {
    if (input.id) {
      const c = await tx.expenseCategory.findFirst({ where: { id: input.id, companyId: cid } });
      if (!c) throw new NotFoundError();
      if (input.archived && c.key && ['rent', 'fuel', 'repair'].includes(c.key)) throw new DomainError('هذا النوع أساسي في الحسابات ولا يمكن إخفاؤه.', 'This type is used by calculations and cannot be hidden.');
      const after = await tx.expenseCategory.update({ where: { id: c.id }, data: { nameAr, nameEn, archived: !!input.archived } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'category.update', entity: 'ExpenseCategory', entityId: c.id, before: c, after });
    } else {
      const c = await tx.expenseCategory.create({ data: { companyId: cid, nameAr, nameEn } });
      await audit(tx, { companyId: cid, actorId: ctx.user.id, action: 'category.create', entity: 'ExpenseCategory', entityId: c.id, after: c });
    }
  });
}

export async function markNotifications(ctx: Ctx, ids: number[] | 'all') {
  await prisma.notification.updateMany({ where: { userId: ctx.user.id, readAt: null, ...(ids === 'all' ? {} : { id: { in: ids } }) }, data: { readAt: new Date() } });
}
