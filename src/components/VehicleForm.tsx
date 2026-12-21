import { ActionForm } from './ActionForm';
import type { ActionState } from '@/app/actions/_run';

type V = { id?: number; code?: string; plate?: string; make?: string; model?: string; year?: number; ownership?: string; notes?: string | null };
export function VehicleForm({ action, v, t, submit, withFiles }: { action: (p: ActionState, f: FormData) => Promise<ActionState>; v?: V; t: (a: string, e: string) => string; submit: string; withFiles?: boolean }) {
  return (
    <ActionForm action={action} submit={submit} className="card">
      {v?.id && <input type="hidden" name="id" value={v.id} />}
      <div className="form-grid">
        <label className="field"><span>{t('الرقم الداخلي', 'Internal number')}</span><input name="code" defaultValue={v?.code} required maxLength={12} /></label>
        <label className="field"><span>{t('اللوحة', 'Plate')}</span><input name="plate" defaultValue={v?.plate} required maxLength={20} dir="ltr" /></label>
        <label className="field"><span>{t('الشركة المصنّعة', 'Make')}</span><input name="make" defaultValue={v?.make} required /></label>
        <label className="field"><span>{t('الموديل', 'Model')}</span><input name="model" defaultValue={v?.model} required /></label>
        <label className="field"><span>{t('سنة الصنع', 'Year')}</span><input name="year" type="number" min={1990} max={2035} defaultValue={v?.year ?? 2024} required /></label>
        <label className="field"><span>{t('نوع الملكية', 'Ownership')}</span>
          <select name="ownership" defaultValue={v?.ownership ?? 'RENTED'}>
            <option value="RENTED">{t('مستأجرة', 'Rented')}</option>
            <option value="OWNED">{t('مملوكة', 'Owned')}</option>
          </select>
          <small>{t('المملوكة لا تحتاج عقد إيجار، ولا يُضاف إهلاك أو تمويل للتكلفة.', 'Owned vehicles need no rental contract; no depreciation or financing is added.')}</small>
        </label>
        <label className="field full"><span>{t('ملاحظات', 'Notes')}</span><textarea name="notes" defaultValue={v?.notes ?? ''} maxLength={1000} /></label>
        {withFiles && <label className="field full"><span>{t('مرفقات (اختياري)', 'Attachments (optional)')}</span><input type="file" name="files" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>}
      </div>
    </ActionForm>
  );
}
