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
    ref.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') router.replace(closeHref, { scroll: false }); };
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
