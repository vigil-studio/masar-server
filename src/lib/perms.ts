// الصلاحيات. الاعتماد المالي ليس صلاحية قابلة للمنح: هو للمالك فقط في هذه النسخة.
// إعادة المصروف المعتمد للمراجعة تُخرجه من الحساب، فهي للمالك افتراضيًا ولا تدخل في أي دور جاهز. للمالك أن يمنحها لدور يختاره.
export const STAFF_PERMS = [
  ['users.view', 'عرض المستخدمين', 'View users'],
  ['users.manage', 'إنشاء المستخدمين وتعديلهم', 'Create and edit users'],
  ['roles.manage', 'إدارة الأدوار والصلاحيات', 'Manage roles and permissions'],
  ['settings.manage', 'تعديل الإعدادات', 'Change settings'],
  ['audit.view', 'عرض سجل النشاط', 'View activity log'],
  ['vehicles.view', 'عرض السيارات', 'View vehicles'],
  ['vehicles.manage', 'إضافة السيارات وتعديل حالتها', 'Add vehicles and change status'],
  ['contracts.view', 'عرض العقود', 'View contracts'],
  ['contracts.manage', 'إدارة العقود ومكاتب التأجير', 'Manage contracts and rental offices'],
  ['custody.manage', 'تعيين السيارات واعتماد التسليم', 'Assign vehicles and approve returns'],
  ['odometer.manage', 'إدخال قراءات العداد وتصحيحها', 'Enter and correct odometer readings'],
  ['issues.view', 'عرض كل البلاغات', 'View all issues'],
  ['issues.manage', 'متابعة البلاغات وإسنادها', 'Handle and assign issues'],
  ['accidents.view', 'عرض الحوادث', 'View accidents'],
  ['accidents.manage', 'تسجيل الحوادث ومتابعتها وإغلاقها', 'Record, follow up and close accidents'],
  ['documents.view', 'عرض وثائق السيارات', 'View vehicle documents'],
  ['documents.manage', 'رفع وثائق السيارات واستبدالها', 'Upload and replace vehicle documents'],
  ['costs.view', 'عرض المبالغ والتكاليف', 'View amounts and costs'],
  ['expenses.create', 'تسجيل المصاريف والتقديرات والتسويات', 'Record expenses, estimates and settlements'],
  ['expenses.return', 'إعادة مصروف معتمد للمراجعة', 'Return an approved expense for review'],
  ['fuel.view', 'عرض الوقود', 'View fuel'],
  ['fuel.sync', 'جلب سجلات الوقود', 'Fetch fuel records'],
  ['map.view', 'عرض الخريطة التجريبية', 'View demo map'],
  ['integrations.view', 'عرض حالة الربط وسجل المزامنة', 'View integration status and sync log'],
  ['integrations.manage', 'تشغيل الربط وإيقافه وربط السيارات بأرقام المزوّد', 'Start and stop integrations, map vehicles to provider IDs'],
  ['orders.import', 'استيراد تقارير الطلبات', 'Import order reports'],
  ['reports.view', 'عرض التقارير والمقارنة', 'View reports and comparison'],
  ['reports.export', 'تصدير التقارير', 'Export reports'],
] as const;

export const DRIVER_PERMS = [
  ['driver.handover', 'الاستلام وطلب التسليم', 'Pickup and return request'],
  ['driver.odometer', 'تحديث العداد', 'Update odometer'],
  ['driver.issues', 'رفع البلاغات ومتابعتها', 'Report and follow issues'],
  ['driver.accidents', 'الإبلاغ عن حادث لسيارته ومتابعته', 'Report and follow an accident for own vehicle'],
  ['driver.history', 'عرض سجل عهده', 'View own custody history'],
] as const;

export type Perm = (typeof STAFF_PERMS)[number][0] | (typeof DRIVER_PERMS)[number][0];
export type RoleKind = 'OWNER' | 'STAFF' | 'DRIVER';
export const ALL_STAFF: Perm[] = STAFF_PERMS.map((p) => p[0]);
export const ALL_DRIVER: Perm[] = DRIVER_PERMS.map((p) => p[0]);

export const DEFAULT_OPS: Perm[] = [
  'users.view', 'vehicles.view', 'vehicles.manage', 'contracts.view', 'custody.manage', 'odometer.manage',
  'issues.view', 'issues.manage', 'accidents.view', 'accidents.manage', 'documents.view', 'documents.manage', 'integrations.view',
  'costs.view', 'expenses.create', 'fuel.view', 'fuel.sync', 'map.view',
  'orders.import', 'reports.view', 'reports.export',
];
export const DEFAULT_DRIVER: Perm[] = ['driver.handover', 'driver.odometer', 'driver.issues', 'driver.accidents'];

export function parsePerms(json: string): Perm[] {
  try {
    const v = JSON.parse(json);
    return Array.isArray(v) ? (v.filter((x) => typeof x === 'string') as Perm[]) : [];
  } catch {
    return [];
  }
}
/** الصلاحيات الفعلية حسب نوع الدور (المالك يملك كل صلاحيات الإدارة) */
export function effectivePerms(kind: string, json: string): Set<Perm> {
  if (kind === 'OWNER') return new Set(ALL_STAFF);
  const allowed = kind === 'DRIVER' ? ALL_DRIVER : ALL_STAFF;
  return new Set(parsePerms(json).filter((p) => (allowed as string[]).includes(p)) as Perm[]);
}

/** مبلغ الإيجار مبلغ مالي: يراه من يملك «عرض المبالغ» أو من يدير العقود (هو من يكتبه). عرض العقود وحده لا يكفي. */
export const canSeeRent = (perms: Set<string>) => perms.has('costs.view') || perms.has('contracts.manage');
