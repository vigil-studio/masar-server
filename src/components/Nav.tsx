'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import {
  House, Car, FileText, Wrench, Receipt, FileBarChart, Ellipsis, X, ChevronDown,
  KeyRound, Users, Settings, History, Bell, type LucideIcon,
} from 'lucide-react';

export type NavItem = { href: string; label: string; count?: number };
export type Section = NavItem & { key: string; match: string[]; children?: NavItem[] };

const ICONS: Record<string, LucideIcon> = { home: House, fleet: Car, contracts: FileText, issues: Wrench, expenses: Receipt, reports: FileBarChart };
const EXTRA_ICONS: Record<string, LucideIcon> = { '/users': Users, '/settings': Settings, '/activity': History, '/notifications': Bell, '/change-password': KeyRound };
const under = (path: string, href: string) => path === href || path.startsWith(href + '/');
const sectionOf = (path: string, secs: Section[]) => secs.find((s) => s.match.some((m) => under(path, m)));

/**
 * هيكل الموظفين: شريط علوي فحمي بالأقسام الأساسية (مع عدد المعلّق)، وتحته شريط فرعي لصفحات القسم.
 * صفحات الإدارة في قائمة «المزيد». في الجوال: شريط سفلي بأربعة أقسام + «المزيد».
 */
export function Shell({ sections, extra, tools, account, children, brand, menuLabel, moreLabel, closeLabel, skipLabel, demo }: {
  sections: Section[]; extra: NavItem[]; tools: ReactNode; account: ReactNode; children: ReactNode; brand: ReactNode;
  menuLabel: string; moreLabel: string; closeLabel: string; skipLabel: string; demo: ReactNode;
}) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLDetailsElement>(null);
  useEffect(() => { setOpen(false); moreRef.current?.removeAttribute('open'); }, [path]);
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); moreRef.current?.removeAttribute('open'); } };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  const cur = sectionOf(path, sections);
  const extraCur = extra.some((i) => under(path, i.href));
  const sub = cur?.children && cur.children.length > 1 ? cur.children : null;
  const subCur = sub ? [...sub].sort((a, b) => b.href.length - a.href.length).find((i) => under(path, i.href)) : null;
  const tabs = sections.slice(0, 4);
  const rest = sections.slice(4);
  const extraCount = extra.reduce((n, i) => n + (i.count ?? 0), 0);
  const restCount = rest.reduce((n, i) => n + (i.count ?? 0), 0) + extraCount;
  const count = (n?: number) => (n ? <em className="count">{n}</em> : null);
  return (
    <div className={`app staff${open ? ' open' : ''}`}>
      <a href="#main" className="skip">{skipLabel}</a>
      <header className="bar">
        <div className="bar-in">
          <Link href="/dashboard" className="bar-brand">{brand}</Link>
          <nav className="bar-nav" aria-label={menuLabel}>
            {sections.map((s) => (
              <Link key={s.key} href={s.href} className="bar-link" aria-current={cur?.key === s.key ? 'page' : undefined}>
                <span>{s.label}</span>{count(s.count)}
              </Link>
            ))}
            {extra.length > 0 && (
              <details className="bar-more" ref={moreRef}>
                <summary className="bar-link" aria-current={extraCur ? 'page' : undefined}><span>{moreLabel}</span>{count(extraCount)}<ChevronDown size={14} aria-hidden="true" /></summary>
                <div className="menu">
                  {extra.map((i) => { const I = EXTRA_ICONS[i.href] ?? Ellipsis; return <Link key={i.href} href={i.href} className="menu-row" aria-current={under(path, i.href) ? 'page' : undefined}><I size={17} aria-hidden="true" />{i.label}{count(i.count)}</Link>; })}
                </div>
              </details>
            )}
          </nav>
          <div className="bar-tools">{tools}</div>
        </div>
      </header>
      {demo && <div className="m-demo">{demo}</div>}
      {sub && (
        <nav className="subnav" aria-label={cur!.label}>
          <div className="subnav-in">
            {sub.map((i) => <Link key={i.href} href={i.href} aria-current={subCur?.href === i.href ? 'page' : undefined}>{i.label}{count(i.count)}</Link>)}
          </div>
        </nav>
      )}
      <main className="main page" id="main" tabIndex={-1} key={path}>{children}</main>
      <nav className="tabbar" aria-label={menuLabel}>
        {tabs.map((s) => { const I = ICONS[s.key] ?? House; return <Link key={s.key} href={s.href} className="tab" aria-current={cur?.key === s.key ? 'page' : undefined}><I size={19} strokeWidth={1.75} aria-hidden="true" /><span>{s.label}</span>{count(s.count)}</Link>; })}
        <button type="button" className="tab" onClick={() => setOpen(true)} aria-expanded={open} aria-current={(cur && rest.includes(cur)) || extraCur ? 'page' : undefined}><Ellipsis size={19} aria-hidden="true" /><span>{moreLabel}</span>{count(restCount)}</button>
      </nav>
      <div className="sheet-wrap" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }} aria-hidden={!open}>
        <div className="sheet" role="dialog" aria-modal="true" aria-label={moreLabel}>
          {account}
          {[...rest, ...extra].map((i) => { const I = ICONS[(i as Section).key] ?? EXTRA_ICONS[i.href] ?? Ellipsis; return <Link key={i.href} href={i.href} className="sheet-row" tabIndex={open ? 0 : -1}><I size={18} aria-hidden="true" />{i.label}{count(i.count)}</Link>; })}
          <button type="button" className="sheet-row muted" onClick={() => setOpen(false)} tabIndex={open ? 0 : -1}><X size={18} aria-hidden="true" />{closeLabel}</button>
        </div>
      </div>
    </div>
  );
}
