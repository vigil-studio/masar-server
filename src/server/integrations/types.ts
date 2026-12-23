/** عقد موحّد بين المنصة وأي مزوّد. لا يحتوي أي endpoint: كل مزوّد يُكتب من توثيقه الرسمي في ملفه. */
export type ProviderKey = 'WAIE' | 'PETROAPP' | 'AWTL' | 'DEMO' | 'DEMO2';
export type SyncErrorCode = 'NOT_CONNECTED' | 'AUTH' | 'RATE_LIMIT' | 'TIMEOUT' | 'UNAVAILABLE' | 'BAD_RESPONSE' | 'INTERNAL';

/** خطأ مصنّف. الرسالة رمز فقط: لا نضع رد المزوّد ولا العنوان ولا أي سر في الخطأ أو السجل. */
export class ProviderError extends Error {
  constructor(public code: SyncErrorCode, public retryAfterMs?: number) { super(code); }
  get retryable() { return this.code === 'RATE_LIMIT' || this.code === 'TIMEOUT' || this.code === 'UNAVAILABLE'; }
}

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

type Base = { provider: ProviderKey; simulated: boolean; readiness(): Readiness };
export type FuelAdapter = Base & {
  kind: 'FUEL';
  /** إعادة جلب أيام سابقة لأن بعض العمليات تصل متأخرة. التكرار يُمنع بالرقم الفريد. */
  overlapDays: number;
  firstImportDays: number;
  windowDays: number;
  /** المزوّد لا يعطي رقم عملية، فنكشف احتمال التعديل داخل المصدر نفسه أيضًا */
  syntheticIds: boolean;
  fetchRange(i: { from: string; to: string; until: Date; vehicles: MappedVehicle[] }): Promise<FuelItem[]>;
};
export type TrackingAdapter = Base & { kind: 'TRACKING'; fetchPositions(i: { vehicles: MappedVehicle[] }): Promise<PositionItem[]> };
export type Adapter = FuelAdapter | TrackingAdapter;
