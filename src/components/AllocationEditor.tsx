'use client';
import { useMemo, useState } from 'react';
import { parseSar } from '@/lib/money';

type V = { id: number; label: string };
/** محرر الدفع: سيارة واحدة أو توزيع مشترك. يعرض الفرق بين مجموع التوزيع والإجمالي قبل الإرسال. */
export function AllocationEditor({ vehicles, t, defaultVehicle, defaultMode = 'single', defaultRows }: { vehicles: V[]; t: Record<string, string>; defaultVehicle?: number; defaultMode?: 'single' | 'shared'; defaultRows?: { vehicleId: number; amount: string }[] }) {
  const [mode, setMode] = useState<'single' | 'shared'>(defaultMode);
  const [rows, setRows] = useState<{ vehicleId: number; amount: string }[]>(defaultRows ?? [{ vehicleId: 0, amount: '' }, { vehicleId: 0, amount: '' }]);
  const sum = useMemo(() => rows.reduce((s, r) => s + (parseSar(r.amount) ?? 0) / 100, 0), [rows]);
  return (
    <fieldset className="full">
      <legend>{t.legend}</legend>
      <div className="row">
        <label className="check"><input type="radio" name="mode" value="single" checked={mode === 'single'} onChange={() => setMode('single')} /> {t.single}</label>
        <label className="check"><input type="radio" name="mode" value="shared" checked={mode === 'shared'} onChange={() => setMode('shared')} /> {t.shared}</label>
      </div>
      {mode === 'single' ? (
        <label className="field mt-s"><span>{t.vehicle}</span>
          <select name="vehicleId" defaultValue={defaultVehicle ?? ''} required>
            <option value="" disabled>{t.choose}</option>
            {vehicles.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
          </select>
        </label>
      ) : (
        <div className="stack mt-s">
          <p className="tiny muted" style={{ margin: 0 }}>{t.hint}</p>
          {rows.map((r, i) => (
            <div className="row" key={i}>
              <select name="alloc_vehicle" value={r.vehicleId || ''} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, vehicleId: Number(e.target.value) } : x)))} aria-label={t.vehicle} style={{ flex: 1, minWidth: 140 }} required>
                <option value="" disabled>{t.choose}</option>
                {vehicles.map((v) => <option key={v.id} value={v.id}>{v.label}</option>)}
              </select>
              <input name="alloc_amount" inputMode="decimal" value={r.amount} onChange={(e) => setRows(rows.map((x, k) => (k === i ? { ...x, amount: e.target.value } : x)))} placeholder={t.amount} aria-label={t.amount} style={{ width: 140 }} required />
              {rows.length > 2 && <button type="button" className="btn small" onClick={() => setRows(rows.filter((_, k) => k !== i))} aria-label={t.remove}>×</button>}
            </div>
          ))}
          <div className="row between">
            <button type="button" className="btn small" onClick={() => setRows([...rows, { vehicleId: 0, amount: '' }])}>{t.add}</button>
            <span className="small">{t.sum}: <b className="num">{sum.toFixed(2)}</b></span>
          </div>
        </div>
      )}
    </fieldset>
  );
}
