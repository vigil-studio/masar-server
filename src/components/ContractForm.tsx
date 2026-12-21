'use client';
import { useState } from 'react';
import { ActionForm } from './ActionForm';
import type { ActionState } from '@/app/actions/_run';

type Row = { vehicleId: number; rent: string; odo: string };
type Props = {
  action: (p: ActionState, f: FormData) => Promise<ActionState>;
  T: Record<string, string>;
  offices: { id: number; name: string }[];
  vehicles: { id: number; label: string }[];
  services: { key: string; label: string }[];
  c?: { id: number; officeId: number; number: string; startDate: string; endDate: string; pricingBasis: string; pricingNote: string | null; kmLimit: number | null; kmLimitScope: string | null; alertDays: number; notes: string | null; rows: Row[]; services: Record<string, string | null> };
};

export function ContractForm({ action, T, offices, vehicles, services, c }: Props) {
  const [rows, setRows] = useState<Row[]>(c?.rows ?? [{ vehicleId: 0, rent: '', odo: '' }]);
  const [km, setKm] = useState(c?.kmLimit ? String(c.kmLimit) : '');
  return (
    <ActionForm action={action} submit={T.save} className="card">
      {c && <input type="hidden" name="id" value={c.id} />}
      <div className="form-grid">
        <label className="field"><span>{T.number}</span><input name="number" defaultValue={c?.number} required /></label>
        <label className="field"><span>{T.office}</span>
          <select name="officeId" defaultValue={c?.officeId ?? ''} required><option value="" disabled>{T.choose}</option>{offices.map((o) => <option key={o.id} value={o.id}>{o.name}</option>)}</select>
        </label>
        <label className="field"><span>{T.start}</span><input type="date" name="startDate" defaultValue={c?.startDate} required /></label>
        <label className="field"><span>{T.end}</span><input type="date" name="endDate" defaultValue={c?.endDate} required /></label>
        <label className="field"><span>{T.basis}</span>
          <select name="pricingBasis" defaultValue={c?.pricingBasis ?? 'MONTHLY'}><option value="MONTHLY">{T.monthly}</option><option value="DAILY">{T.daily}</option><option value="FIXED_PERIOD">{T.fixed}</option></select>
          <small>{T.basisHint}</small>
        </label>
        <label className="field"><span>{T.pricingNote}</span><input name="pricingNote" defaultValue={c?.pricingNote ?? T.pricingNoteDefault} /></label>
        <fieldset className="full">
          <legend>{T.vehicles}</legend>
          <div className="stack">
            {rows.map((r, i) => (
              <div className="row" key={i}>
                <select name="cv_vehicle" value={r.vehicleId || ''} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, vehicleId: Number(e.target.value) } : x)))} required aria-label={T.vehicle} style={{ flex: 1, minWidth: 150 }}>
                  <option value="" disabled>{T.vehicle}</option>{vehicles.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
                </select>
                <input name="cv_rent" inputMode="decimal" value={r.rent} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, rent: e.target.value } : x)))} placeholder={T.rent} aria-label={T.rent} required style={{ width: 170 }} />
                <input name="cv_odo" inputMode="numeric" value={r.odo} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, odo: e.target.value } : x)))} placeholder={T.odo} aria-label={T.odo} style={{ width: 150 }} />
                {rows.length > 1 && <button type="button" className="btn small" onClick={() => setRows(rows.filter((_, k) => k !== i))} aria-label={T.remove}>×</button>}
              </div>
            ))}
            <div><button type="button" className="btn small" onClick={() => setRows([...rows, { vehicleId: 0, rent: '', odo: '' }])}>{T.addVehicle}</button></div>
          </div>
        </fieldset>
        <fieldset className="full">
          <legend>{T.services}</legend>
          <div className="grid g2">
            {services.map((s) => (
              <div key={s.key} className="stack" style={{ gap: 4 }}>
                <label className="check"><input type="checkbox" name={`svc_${s.key}`} defaultChecked={c ? s.key in c.services : false} /> {s.label}</label>
                <input name={`svc_${s.key}_terms`} defaultValue={c?.services[s.key] ?? ''} placeholder={T.terms} aria-label={`${s.label} — ${T.terms}`} />
              </div>
            ))}
          </div>
        </fieldset>
        <label className="field"><span>{T.km}</span><input name="kmLimit" inputMode="numeric" value={km} onChange={(e) => setKm(e.target.value)} placeholder={T.kmNone} /></label>
        <label className="field"><span>{T.kmScope}</span>
          <select name="kmLimitScope" defaultValue={c?.kmLimitScope ?? ''} required={!!km && km !== '0'}><option value="">{T.choose}</option><option value="CONTRACT_TOTAL">{T.kmTotal}</option><option value="PER_MONTH">{T.kmMonth}</option></select>
          <small>{T.kmScopeHint}</small>
        </label>
        <label className="field"><span>{T.alertDays}</span><input name="alertDays" inputMode="numeric" defaultValue={c?.alertDays ?? 30} /></label>
        <label className="field"><span>{T.files}</span><input type="file" name="files" multiple accept="image/jpeg,image/png,image/webp,application/pdf" /></label>
        <label className="field full"><span>{T.notes}</span><textarea name="notes" defaultValue={c?.notes ?? ''} /></label>
      </div>
    </ActionForm>
  );
}
