/** عقد موحّد بين المنصة وأي مزوّد. لا يحتوي أي endpoint: كل مزوّد يُكتب من توثيقه الرسمي في ملفه. */
export type ProviderKey = 'WAIE' | 'PETROAPP' | 'AWTL' | 'DEMO' | 'DEMO2';
export type SyncErrorCode = 'NOT_CONNECTED' | 'AUTH' | 'RATE_LIMIT' | 'TIMEOUT' | 'UNAVAILABLE' | 'BAD_RESPONSE' | 'INTERNAL';

/** أقصى انتظار نقبله من المزوّد. قيمة أكبر (أو غير رقمية) لا تُحفظ كموعد: كانت تنتج تاريخًا غير صالح أو تقفل المزوّد سنة. */
export const MAX_RETRY_AFTER_MS = 24 * 3600_000;
/** انتظار مطلوب من المزوّد بعد ضبطه: بلا قيمة إن لم يكن رقمًا، وصفر إن كان سالبًا، والحد الأقصى إن تجاوزه */
export function boundedRetryAfter(ms: number | null | undefined): number | undefined {
  if (typeof ms !== 'number' || Number.isNaN(ms)) return undefined;
  return Math.min(Math.max(0, ms), MAX_RETRY_AFTER_MS);
}

/** خطأ مصنّف. الرسالة رمز فقط: لا نضع رد المزوّد ولا العنوان ولا أي سر في الخطأ أو السجل. */
export class ProviderError extends Error {
  retryAfterMs?: number;
  /** final: خطأ لن تصلحه إعادة المحاولة الفورية (مثل نافذة تجاوزت وقتها المسموح)، فلا تُعاد النافذة */
  constructor(public code: SyncErrorCode, retryAfterMs?: number, private final = false) { super(code); this.retryAfterMs = boundedRetryAfter(retryAfterMs); }
  get retryable() { return !this.final && (this.code === 'RATE_LIMIT' || this.code === 'TIMEOUT' || this.code === 'UNAVAILABLE'); }
}

/** حدود قيم المزوّد. الرقم التعريفي يُرفض إن تجاوز حده (قصّه قد يخلط سيارتين)، والوصف يُقصّ. quantityMl أقصى ما يحمله العمود، والمبلغ حده MAX_AMOUNT. */
export const LIMITS = { externalId: 200, vehicleId: 120, plate: 40, station: 200, documentRef: 200, quantityMl: 2_147_483_647 } as const;

export type FuelItem = {
  externalId: string; // رقم العملية لدى المزوّد، أو بصمة ثابتة إذا لم يعطِ رقمًا
  externalVehicleId: string;
  externalPlate?: string | null;
  at: Date;
  amount: number; // هللة
  quantityMl: number | null;
  station: string | null;
  documentRef: string | null;
};
export type PositionItem = { externalVehicleId: string; lat: number; lng: number; positionAt: Date };
export type MappedVehicle = { vehicleId: number; externalId: string };

/** جاهزية الربط: missing قائمة مفهومة بما ينقص، وليست أسماء أسرار */
export type Readiness = { ready: boolean; missing: { ar: string; en: string }[] };

export type FuelRange = {
  from: string; to: string; until: Date; vehicles: MappedVehicle[];
  /** سجلات مقبولة الحالة وصلت ولم تُقرأ (تاريخ أو مبلغ غير مفهوم): تُحسب «غير صالحة» وتظهر في السجل، ولا توقف النافذة */
  invalid?: (count: number) => void;
  /** نبضة بعد كل صفحة: المشغّل يمدّد بها قفل المزامنة، ويرمي خطأ إن لم يعد القفل له */
  beat?: () => Promise<void>;
};

type Base = { provider: ProviderKey; simulated: boolean; readiness(): Readiness };
export type FuelAdapter = Base & {
  kind: 'FUEL';
  /** إعادة جلب أيام سابقة لأن بعض العمليات تصل متأخرة. التكرار يُمنع بالرقم الفريد. */
  overlapDays: number;
  firstImportDays: number;
  windowDays: number;
  /** المزوّد لا يعطي رقم عملية، فنكشف احتمال التعديل داخل المصدر نفسه أيضًا */
  syntheticIds: boolean;
  fetchRange(i: FuelRange): Promise<FuelItem[]>;
};
export type TrackingAdapter = Base & { kind: 'TRACKING'; fetchPositions(i: { vehicles: MappedVehicle[] }): Promise<PositionItem[]> };
export type Adapter = FuelAdapter | TrackingAdapter;
