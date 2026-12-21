'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import {
  LayoutDashboard, Car, KeyRound, Wrench, FileText, Map as MapIcon, ClipboardCheck, Receipt, Fuel, PackageCheck, BarChart3, FileBarChart,
  Users, Settings, History, Bell, Menu, X, type LucideIcon,
} from 'lucide-react';

export type NavItem = { href: string; label: string; count?: number; group?: string };

const ICONS: Record<string, LucideIcon> = {
  '/dashboard': LayoutDashboard, '/vehicles': Car, '/custody': KeyRound, '/issues': Wrench, '/contracts': FileText, '/map': MapIcon,
  '/approvals': ClipboardCheck, '/expenses': Receipt, '/fuel': Fuel, '/orders': PackageCheck, '/compare': BarChart3, '/reports': FileBarChart,
  '/users': Users, '/settings': Settings, '/activity': History, '/notifications': Bell,
};
const isCurrent = (path: string, href: string) => path === href || (href !== '/dashboard' && path.startsWith(href + '/'));

/**
 * هيكل الموظفين: شريط جانبي (يمين في العربية، يسار في الإنجليزية)، شريط علوي خفيف،
 * وفي الجوال شريط سفلي بأهم أربعة أقسام للدور + «المزيد» يفتح القائمة كاملة.
 */
export function Shell({ items, foot, tools, mobileTools, children, menuLabel, brand, workspace, moreLabel, closeLabel, skipLabel }: {
  items: NavItem[]; foot: ReactNode; tools: ReactNode; mobileTools: ReactNode; children: ReactNode; menuLabel: string; brand: ReactNode;
  workspace: string; moreLabel: string; closeLabel: string; skipLabel: string;
}) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [path]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const current = items.find((i) => isCurrent(path, i.href));
  const groups: { name?: string; items: NavItem[] }[] = [];
  for (const i of items) {
    const last = groups[groups.length - 1];
    if (last && last.name === i.group) last.items.push(i); else groups.push({ name: i.group, items: [i] });
  }
  const tabs = items.filter((i) => i.href !== '/notifications').slice(0, 4);
  const link = (i: NavItem, cls: string) => {
    const Icon = ICONS[i.href] ?? LayoutDashboard;
    return (
      <Link key={i.href} href={i.href} className={cls} aria-current={isCurrent(path, i.href) ? 'page' : undefined}>
        <Icon size={18} strokeWidth={1.75} aria-hidden="true" />
        <span>{i.label}</span>
        {i.count ? <em className="nav-count">{i.count}</em> : null}
      </Link>
    );
  };
  return (
    <div className={`app staff${open ? ' open' : ''}`}>
      <a href="#main" className="skip">{skipLabel}</a>
      <div className="side-col">
        <aside className="side" aria-label={menuLabel}>
          <div className="side-top">
            <Link href="/dashboard" className="brand-link">{brand}</Link>
            <div className="workspace">{workspace}</div>
            <button type="button" className="side-close" onClick={() => setOpen(false)} aria-label={closeLabel}><X size={18} /></button>
          </div>
          <nav className="side-nav">
            {groups.map((g, n) => (
              <div className="nav-group" key={(g.name ?? '') + n}>
                {g.name && <div className="nav-title">{g.name}</div>}
                {g.items.map((i) => link(i, 'nav-item'))}
              </div>
            ))}
          </nav>
          {foot}
        </aside>
      </div>
      <div className="scrim" onClick={() => setOpen(false)} />
      <div className="main-col">
        <header className="m-top">
          <Link href="/dashboard" aria-label="MASAR">{brand}</Link>
          <b>{current?.label ?? ''}</b>
          <div className="m-top-end">{mobileTools}</div>
        </header>
        <header className="topbar">
          <div className="tb-title"><span>{current?.label ?? ''}</span></div>
          <div className="tb-tools">{tools}</div>
        </header>
        <main className="main page" id="main" tabIndex={-1} key={path}>{children}</main>
      </div>
      <nav className="tabbar" aria-label={menuLabel}>
        {tabs.map((i) => link(i, 'tab'))}
        <button type="button" className="tab" onClick={() => setOpen(true)} aria-expanded={open}><Menu size={18} aria-hidden="true" /><span>{moreLabel}</span></button>
      </nav>
    </div>
  );
}
