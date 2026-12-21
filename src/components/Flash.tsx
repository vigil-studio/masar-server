'use client';
import { useEffect, useState } from 'react';

/** إشعار نجاح عام: الخادم يضع الرسالة في كوكي قصير العمر بعد أي إجراء ناجح، وهذا يعرضها ثم يمسحها. */
export function Flash({ raw, close }: { raw: string | null; close: string }) {
  const [msg, setMsg] = useState<{ id: string; text: string } | null>(null);
  useEffect(() => {
    if (!raw) return;
    const v = decodeURIComponent(raw);
    const i = v.indexOf('|');
    setMsg({ id: v.slice(0, i), text: v.slice(i + 1) });
    document.cookie = 'masar_flash=; path=/; max-age=0; samesite=strict';
    const tm = setTimeout(() => setMsg(null), 6000);
    return () => clearTimeout(tm);
  }, [raw]);
  return (
    <div className="toast-host" aria-live="polite">
      {msg && (
        <div className="toast" role="status" key={msg.id} data-testid="toast">
          <span>{msg.text}</span>
          <button type="button" onClick={() => setMsg(null)} aria-label={close}>×</button>
        </div>
      )}
    </div>
  );
}
