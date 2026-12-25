'use client';
import { useEffect, useRef, type ComponentProps } from 'react';

/**
 * قائمة تصفية تطبَّق فور الاختيار. بلا JavaScript يبقى زر التطبيق (noscript).
 * بلوحة المفاتيح: كل سهم في قائمة مغلقة اختيار، فننتظر Enter أو الخروج من الحقل أو توقفًا قصيرًا، ولا نفتح صفحة مع كل سهم.
 */
export function AutoSelect(p: ComponentProps<'select'>) {
  const keys = useRef(false), timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const go = (el: HTMLSelectElement) => { clearTimeout(timer.current); timer.current = undefined; el.form?.requestSubmit(); };
  return (
    <select
      {...p}
      onPointerDown={() => { keys.current = false; }}
      onKeyDown={(e) => { if (e.key === 'Enter' && timer.current) { e.preventDefault(); go(e.currentTarget); } else keys.current = true; }}
      onBlur={(e) => { if (timer.current) go(e.currentTarget); }}
      onChange={(e) => {
        const el = e.currentTarget;
        if (!keys.current) { go(el); return; }
        clearTimeout(timer.current); timer.current = setTimeout(() => go(el), 1200);
      }}
    />
  );
}
