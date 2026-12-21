import type { ActionState } from '@/app/actions/_run';
import { ActionForm } from './ActionForm';

/**
 * قرار اعتماد/رفض في نموذجين منفصلين: لا نعتمد على قيمة الزر المضغوط،
 * فلا يمكن أن يتحول الاعتماد إلى رفض أو العكس.
 */
export function Decide({ action, idName, id, t, overrun, noteName = 'note', small = true }: {
  action: (p: ActionState, f: FormData) => Promise<ActionState>;
  idName: string; id: number; t: (a: string, e: string) => string;
  overrun?: string; noteName?: string; small?: boolean;
}) {
  const s = small ? ' small' : '';
  return (
    <div className="decide">
      <ActionForm action={action} submit={t('اعتماد', 'Approve')} submitClass={`btn primary${s}`}>
        <input type="hidden" name={idName} value={id} /><input type="hidden" name="decision" value="approve" />
        {overrun && <label className="check notice warn small"><input type="checkbox" name="overrun" /> {overrun}</label>}
      </ActionForm>
      <ActionForm action={action} submit={t('رفض', 'Reject')} submitClass={`btn danger${s}`}>
        <input type="hidden" name={idName} value={id} /><input type="hidden" name="decision" value="reject" />
        <input name={noteName} placeholder={t('سبب الرفض', 'Rejection reason')} aria-label={t('سبب الرفض', 'Rejection reason')} required />
      </ActionForm>
    </div>
  );
}
