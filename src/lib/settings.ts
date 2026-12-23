import { prisma } from './db';

export const SETTING_DEFAULTS = {
  'handover.pickup': { odometer: true, fuel: true, photos: false, notes: false },
  'handover.return': { odometer: true, fuel: true, photos: false, notes: false },
  'odometer.maxDailyKm': 1200, // أعلى زيادة منطقية لكل يوم منذ آخر قراءة
  'odometer.staleDays': 7, // تنبيه القراءة القديمة وتذكير المندوب
  'contracts.alertDaysDefault': 30,
  'km.alertPercent': 90,
  'vat.defaultRateBp': 1500,
  // التنبيه قبل انتهاء الوثيقة بعدد أيام، لكل نوع على حدة
  'documents.alertDays.OPERATION_CARD': 30,
  'documents.alertDays.INSURANCE': 30,
  'documents.alertDays.PERIODIC_INSPECTION': 30,
  'documents.alertDays.VEHICLE_LICENSE': 30,
  'tracking.staleMinutes': 30, // بعدها يظهر الموقع كآخر موقع معروف لا كموقع حي
  'fuel.conflictMinutes': 30, // عمليتان متقاربتان من مصدرين للسيارة نفسها = تعارض محتمل
  'driver.visible': { history: true },
} as const;
export type SettingKey = keyof typeof SETTING_DEFAULTS;
type V<K extends SettingKey> = (typeof SETTING_DEFAULTS)[K] extends number ? number : (typeof SETTING_DEFAULTS)[K] extends object ? { [P in keyof (typeof SETTING_DEFAULTS)[K]]: (typeof SETTING_DEFAULTS)[K][P] extends boolean ? boolean : (typeof SETTING_DEFAULTS)[K][P] } : never;

export async function getSetting<K extends SettingKey>(companyId: number, key: K): Promise<V<K>> {
  const row = await prisma.setting.findUnique({ where: { companyId_key: { companyId, key } } });
  const def = SETTING_DEFAULTS[key] as unknown;
  if (!row) return def as V<K>;
  try {
    const v = JSON.parse(row.value);
    if (typeof def === 'object' && def) return { ...(def as object), ...v } as V<K>;
    return v as V<K>;
  } catch {
    return def as V<K>;
  }
}
