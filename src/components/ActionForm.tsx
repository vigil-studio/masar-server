'use client';
import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import { useFormStatus } from 'react-dom';
import type { ActionState } from '@/app/actions/_run';

type Props = {
  action: (prev: ActionState, fd: FormData) => Promise<ActionState>;
  children: ReactNode;
  submit?: string;
  pending?: string;
  className?: string;
  resetOnSuccess?: boolean;
  submitClass?: string;
  confirm?: string;
  hideSubmit?: boolean;
  /** عنوان لعرض كلمة مرور مؤقتة مرة واحدة (data.temp) */
  tempLabel?: string;
};

export function SubmitButton({ label, pending, className = 'btn primary' }: { label: string; pending?: string; className?: string }) {
  const { pending: p } = useFormStatus();
  return (
    <button type="submit" className={className} disabled={p} aria-busy={p}>
      <span className={p ? 'swap' : undefined} key={p ? 'p' : 'l'}>{p ? pending ?? '…' : label}</span>
    </button>
  );
}

export function ActionForm({ action, children, submit, pending, className, resetOnSuccess, submitClass, confirm, hideSubmit, tempLabel }: Props) {
  const [state, formAction] = useActionState(action, null);
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok && resetOnSuccess) ref.current?.reset();
  }, [state, resetOnSuccess]);
  return (
    <form
      ref={ref}
      action={formAction}
      className={className}
      onSubmit={(e) => {
        if (confirm && !window.confirm(confirm)) e.preventDefault();
      }}
    >
      {children}
      {state && !state.ok && (
        <div role="alert" className="notice bad mt-s" key={state.at}>{state.error}</div>
      )}
      {state?.ok && tempLabel && typeof state.data?.temp === 'string' && (
        <div className="notice warn mt-s" data-testid="temp-password">
          <div className="small">{tempLabel}</div>
          <code className="ltr" style={{ fontSize: 18, fontWeight: 700, userSelect: 'all' }}>{state.data.temp}</code>
        </div>
      )}
      {!hideSubmit && submit && (
        <div className="row mt-s">
          <SubmitButton label={submit} pending={pending} className={submitClass} />
        </div>
      )}
    </form>
  );
}
