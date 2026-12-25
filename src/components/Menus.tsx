'use client';
import { usePathname } from 'next/navigation';
import { useEffect } from 'react';

const shut = (keep?: Node | null) => document.querySelectorAll<HTMLDetailsElement>('details.acct[open], details.period-custom[open], details.pop[open]').forEach((d) => { if (!keep || !d.contains(keep)) d.open = false; });

/** القوائم المنسدلة (الحساب، الفترة المخصصة): تُغلق بـEscape، أو بالضغط خارجها، أو بالانتقال إلى صفحة أخرى */
export function Menus() {
  const path = usePathname();
  useEffect(() => { shut(); }, [path]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') shut(); };
    const c = (e: MouseEvent) => shut(e.target as Node);
    window.addEventListener('keydown', k); document.addEventListener('click', c);
    return () => { window.removeEventListener('keydown', k); document.removeEventListener('click', c); };
  }, []);
  return null;
}
