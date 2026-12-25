'use client';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';

/** ملخص جانبي (سفلي في الجوال) يُفتح عبر رابط ?car= ويُغلق بالرابط أو Escape أو الضغط خارج اللوحة */
export function Drawer({ label, closeHref, closeLabel, children }: { label: string; closeHref: string; closeLabel: string; children: ReactNode }) {
  const router = useRouter();
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    ref.current?.focus();
    return () => { if (opener?.isConnected) opener.focus({ preventScroll: true }); };
  }, []);
  useEffect(() => {
    const k = (e: KeyboardEvent) => {
      if (e.key === 'Escape') { router.replace(closeHref, { scroll: false }); return; }
      if (e.key !== 'Tab' || !ref.current) return;
      // نافذة معلنة modal: التركيز يدور داخلها ولا يخرج إلى ما خلفها
      const f = [...ref.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), input:not([type=hidden]), select, textarea, summary')].filter((x) => x.offsetParent !== null);
      const first = f[0], last = f.at(-1), on = document.activeElement;
      if (!first || !last) return;
      if (!ref.current.contains(on) || (e.shiftKey ? on === first || on === ref.current : on === last)) { e.preventDefault(); (e.shiftKey ? last : first).focus(); }
    };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [closeHref, router]);
  return (
    <div className="drawer-wrap" onClick={(e) => { if (e.target === e.currentTarget) router.replace(closeHref, { scroll: false }); }}>
      <aside className="drawer" role="dialog" aria-modal="true" aria-label={label} tabIndex={-1} ref={ref}>
        <Link href={closeHref} scroll={false} replace className="drawer-x" aria-label={closeLabel}><X size={20} aria-hidden="true" /></Link>
        {children}
      </aside>
    </div>
  );
}
