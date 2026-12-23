import type { PrismaClient } from '@prisma/client';
import { hashPassword, normalizePhone, tempPassword } from '@/lib/auth';
import { DomainError } from '@/lib/errors';
import { DEFAULT_DRIVER, DEFAULT_OPS } from '@/lib/perms';

/** الأساس المشترك بين الشركة الفعلية والبيانات التجريبية، حتى لا يختلفا. المراحل والفئات تُعدّل لاحقًا من الإعدادات. */
export const BASE_STAGES = [
  ['جديد', 'New', 'OPEN'],
  ['قيد المراجعة', 'Under review', 'WORKING'],
  ['جارٍ التنسيق مع مكتب التأجير أو الورشة', 'Coordinating with rental office or workshop', 'WORKING'],
  ['قيد الإصلاح', 'In repair', 'WORKING'],
  ['جاهز للاستلام', 'Ready for pickup', 'WORKING'],
  ['مغلق', 'Closed', 'CLOSED'],
  ['ملغى', 'Cancelled', 'CANCELLED'],
] as const;
export const BASE_CATEGORIES = [
  ['rent', 'إيجار', 'Rent'], ['fuel', 'وقود', 'Fuel'], ['repair', 'إصلاح غير مشمول', 'Non-covered repair'], ['wash', 'غسيل', 'Car wash'],
  ['parking', 'مواقف', 'Parking'], ['towing', 'سحب', 'Towing'], ['fees', 'رسوم إضافية', 'Extra fees'], ['other', 'أخرى', 'Other'],
] as const;

export type NewCompany = { name: string; nameEn: string; ownerName: string; ownerPhone: string };

export function checkCompany(i: NewCompany) {
  const name = String(i.name ?? '').trim(), nameEn = String(i.nameEn ?? '').trim(), ownerName = String(i.ownerName ?? '').trim(), ownerPhone = normalizePhone(i.ownerPhone);
  if (name.length < 2 || name.length > 120) throw new DomainError('اكتب اسم الشركة بالعربية.', 'Enter the company name in Arabic.');
  if (nameEn.length < 2 || nameEn.length > 120) throw new DomainError('اكتب اسم الشركة بالإنجليزية.', 'Enter the company name in English.');
  if (ownerName.length < 2 || ownerName.length > 80) throw new DomainError('اكتب اسم المالك.', 'Enter the owner name.');
  if (!ownerPhone) throw new DomainError('رقم جوال المالك غير صحيح. الصيغة: 05XXXXXXXX', 'Invalid owner mobile number. Format: 05XXXXXXXX');
  return { name, nameEn, ownerName, ownerPhone };
}

/**
 * شركة نظيفة ومالك أول، بلا أي بيانات تجريبية. تعمل على قاعدة فارغة فقط.
 * كلمة المرور المؤقتة تُرجع مرة واحدة ولا تُحفظ، والمالك ملزم بتغييرها عند أول دخول.
 */
export async function createCompany(db: PrismaClient, input: NewCompany) {
  const i = checkCompany(input), password = tempPassword(), passwordHash = await hashPassword(password);
  return db.$transaction(async (tx) => {
    if ((await tx.company.count()) || (await tx.user.count())) throw new DomainError('القاعدة ليست فارغة. لم يتغير شيء.', 'The database is not empty. Nothing was changed.', 'NOT_EMPTY');
    const c = await tx.company.create({ data: { name: i.name, nameEn: i.nameEn, isDemo: false } }), companyId = c.id;
    await tx.issueStage.createMany({ data: BASE_STAGES.map(([nameAr, nameEn, kind], k) => ({ companyId, nameAr, nameEn, kind, order: k + 1 })) });
    await tx.expenseCategory.createMany({ data: BASE_CATEGORIES.map(([key, nameAr, nameEn]) => ({ companyId, key, nameAr, nameEn })) });
    await tx.dataSource.createMany({ data: [
      { companyId, key: 'fuel', nameAr: 'الوقود', nameEn: 'Fuel', mode: 'NONE', note: 'غير مربوط' },
      { companyId, key: 'tracking', nameAr: 'التتبّع', nameEn: 'Tracking', mode: 'NONE', note: 'غير مربوط' },
      { companyId, key: 'orders', nameAr: 'تقارير الطلبات', nameEn: 'Order reports', mode: 'IMPORT', note: 'استيراد من القالب الموحّد' },
    ] });
    const owner = await tx.role.create({ data: { companyId, key: 'owner', nameAr: 'المالك', nameEn: 'Owner', kind: 'OWNER', permissions: '[]', system: true } });
    await tx.role.create({ data: { companyId, key: 'ops', nameAr: 'مسؤول التشغيل', nameEn: 'Operations manager', kind: 'STAFF', permissions: JSON.stringify(DEFAULT_OPS), system: true } });
    await tx.role.create({ data: { companyId, key: 'driver', nameAr: 'المندوب', nameEn: 'Driver', kind: 'DRIVER', permissions: JSON.stringify([...DEFAULT_DRIVER, 'driver.history']), system: true } });
    const u = await tx.user.create({ data: { companyId, roleId: owner.id, name: i.ownerName, phone: i.ownerPhone, passwordHash, mustChangePassword: true } });
    await tx.auditLog.create({ data: { companyId, actorId: null, action: 'company.init', entity: 'company', entityId: companyId, reason: 'تهيئة شركة جديدة ومالك أول' } });
    return { companyId, ownerId: u.id, ownerPhone: i.ownerPhone, password };
  });
}
