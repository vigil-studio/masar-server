'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

export type NavItem = { href: string; label: string; count?: number; group?: string };

export function Shell({ items, side, children, menuLabel, brand }: { items: NavItem[]; side: ReactNode; children: ReactNode; menuLabel: string; brand: ReactNode }) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  let lastGroup: string | undefined;
  return (
    <div className={`shell${open ? ' open' : ''}`}>
      <a href="#main" className="skip">{menuLabel === 'القائمة' ? 'تخطَّ إلى المحتوى' : 'Skip to content'}</a>
      <aside className="side" aria-label={menuLabel}>
        {brand}
        <nav className="nav">
          {items.map((i) => {
            const head = i.group && i.group !== lastGroup ? <div className="nav-group" key={'g' + i.group}>{i.group}</div> : null;
            lastGroup = i.group;
            const current = path === i.href || (i.href !== '/dashboard' && path.startsWith(i.href + '/'));
            return [
              head,
              <Link key={i.href} href={i.href} aria-current={current ? 'page' : undefined}>
                {i.label}
                {i.count ? <span className="count">{i.count}</span> : null}
              </Link>,
            ];
          })}
        </nav>
        {side}
      </aside>
      <div className="scrim" onClick={() => setOpen(false)} />
      <div style={{ minWidth: 0 }}>
        <div className="mobile-bar">
          <button type="button" onClick={() => setOpen(true)} aria-expanded={open}>{menuLabel}</button>
          <b>{menuLabel === 'القائمة' ? 'مسار' : 'MASAR'}</b>
        </div>
        <main className="main" id="main">{children}</main>
      </div>
    </div>
  );
}
