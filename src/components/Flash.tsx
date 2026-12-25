'use client';
import { useEffect, useState } from 'react';

/** إشعار عام: الخادم يضع الرسالة في كوكي قصير العمر بعد أي إجراء ناجح، وهذا يعرضها ثم يمسحها. «!» في أولها: تعارض لا نجاح. */
export function Flash({ raw, close }: { raw: string | null; close: string }) {
  const [msg, setMsg] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (!raw) return;
    const v = decodeURIComponent(raw);
    const i = v.indexOf('|');
    setMsg({ id: v.slice(0, i), text: v.slice(i + 1) });
    document.cookie = 'masar_flash=; path=/; max-age=0; samesite=strict';
    const tm = setTimeout(() => setMsg(null), v[0] === '!' ? 12000 : 6000);
    return () => clearTimeout(tm);
  }, [raw]);
  const bad = msg?.id[0] === '!';
  return (
    <div className="toast-host" aria-live="polite">
      {msg && (
        <div className="toast" role={bad ? 'alert' : 'status'} key={msg.id} data-testid="toast">
          {!bad && <svg className="tick" width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true"><path d="m4 9.5 3.4 3.4L14 6" pathLength="1" /></svg>}
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} aria-label={close}>×</button>
        </div>
      )}
    </div>
  );
}
