'use client';
import { useActionState } from 'react';
import { SubmitButton } from './ActionForm';
import type { ActionState } from '@/app/actions/_run';

type Row = { driverCode: string; name: string; phone: string; password: string };
type Labels = { submit: string; pending: string; warn: string; download: string; code: string; name: string; phone: string; password: string };
/** كلمات المرور تبقى في ذاكرة هذه الصفحة فقط: لا تُحفظ في الخادم ولا في المتصفح، وتختفي عند المغادرة. */
export function IssuePasswords({ action, waiting, l }: { action: (prev: ActionState, fd: FormData) => Promise<ActionState>; waiting: number; l: Labels }) {
  const [state, run] = useActionState(action, null);
  const list = (state?.ok ? state.data?.list : null) as Row[] | null;
  const download = () => {
    // علامة ' تمنع برامج الجداول من تفسير الاسم كصيغة
    const safe = (s: string) => `"${(/^[=+\-@\t\r]/.test(s) ? `'${s}` : s).replace(/"/g, '""')}"`;
    const csv = '\ufeff' + [[l.code, l.name, l.phone, l.password], ...list!.map((r) => [r.driverCode, r.name, r.phone, r.password])].map((r) => r.map(safe).join(',')).join('\r\n');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv;charset=utf-8' })); a.download = 'masar-driver-passwords.csv'; a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
  return (
    <>
      {waiting > 0 && <form action={run}><SubmitButton label={l.submit} pending={l.pending} /></form>}
      {state && !state.ok && <div role="alert" className="notice bad mt-s">{state.error}</div>}
      {list && (
        <div className="mt-s" data-testid="passwords">
          <div className="notice warn small">{l.warn}</div>
          <div className="row mt-s"><button type="button" className="btn" onClick={download}>{l.download}</button></div>
          <div className="table-wrap mt-s"><table>
            <thead><tr><th>{l.code}</th><th>{l.name}</th><th>{l.phone}</th><th>{l.password}</th></tr></thead>
            <tbody>{list.map((r) => <tr key={r.phone}><td className="ltr small">{r.driverCode}</td><td className="small">{r.name}</td><td className="ltr small">{r.phone}</td><td><code className="ltr" style={{ userSelect: 'all' }}>{r.password}</code></td></tr>)}</tbody>
          </table></div>
        </div>
      )}
    </>
  );
}
