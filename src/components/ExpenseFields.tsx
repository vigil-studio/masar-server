import { AllocationEditor } from './AllocationEditor';

type Veh = { id: number; code: string; plate: string };
export function ExpenseFields({ t, vehicles, d }: {
  t: (a: string, e: string) => string; vehicles: Veh[];
  d?: { vehicleId?: number | null; description?: string; docDate?: string; serviceStart?: string; serviceEnd?: string; vatMode?: string; vatRate?: string; amount?: string; allocations?: { vehicleId: number; amount: string }[] };
}) {
  const shared = !!d?.allocations?.length;
  return (
    <>
      <AllocationEditor
        vehicles={vehicles.map((v) => ({ id: v.id, label: `${v.code} — ${v.plate}` }))}
        defaultVehicle={d?.vehicleId ?? undefined}
        defaultMode={shared ? 'shared' : 'single'}
        defaultRows={shared ? d!.allocations : undefined}
        t={{ legend: t('السيارة', 'Vehicle'), single: t('سيارة واحدة', 'One vehicle'), shared: t('مصروف مشترك يوزّع يدويًا', 'Shared, allocated manually'), vehicle: t('السيارة', 'Vehicle'), choose: t('اختر', 'Choose'), amount: t('المبلغ شامل الضريبة', 'Amount incl. VAT'), add: t('إضافة سيارة', 'Add vehicle'), remove: t('حذف السطر', 'Remove row'), sum: t('مجموع التوزيع', 'Allocation total'), hint: t('مبالغ التوزيع شاملة الضريبة، ويجب أن يساوي مجموعها إجمالي المستند.', 'Allocation amounts include VAT and must add up to the document total.') }}
      />
      <label className="field full"><span>{t('الوصف', 'Description')}</span><input name="description" defaultValue={d?.description} required maxLength={200} /></label>
      <label className="field"><span>{t('تاريخ المستند', 'Document date')}</span><input type="date" name="docDate" defaultValue={d?.docDate} required /></label>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 1 }}><span>{t('فترة الخدمة من', 'Service from')}</span><input type="date" name="serviceStart" defaultValue={d?.serviceStart} required /></label>
        <label className="field" style={{ flex: 1 }}><span>{t('إلى', 'to')}</span><input type="date" name="serviceEnd" defaultValue={d?.serviceEnd} /></label>
      </div>
      <label className="field"><span>{t('أساس الضريبة', 'VAT basis')}</span>
        <select name="vatMode" defaultValue={d?.vatMode ?? 'INCLUSIVE'}>
          <option value="INCLUSIVE">{t('المبلغ شامل الضريبة', 'Amount includes VAT')}</option>
          <option value="EXCLUSIVE">{t('المبلغ قبل الضريبة', 'Amount before VAT')}</option>
          <option value="EXEMPT">{t('غير خاضع للضريبة', 'Not subject to VAT')}</option>
        </select>
      </label>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <label className="field" style={{ flex: 2 }}><span>{t('المبلغ (ر.س)', 'Amount (SAR)')}</span><input name="amount" inputMode="decimal" defaultValue={d?.amount} required /></label>
        <label className="field" style={{ flex: 1 }}><span>{t('نسبة الضريبة ٪', 'VAT %')}</span><input name="vatRate" inputMode="decimal" defaultValue={d?.vatRate ?? '15'} /></label>
      </div>
    </>
  );
}
