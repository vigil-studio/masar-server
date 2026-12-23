'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';
import {
  House, ArrowLeft, Car, FileText, Wrench, Receipt, ChartColumn, Ellipsis, X,
  Users, Settings, History, Bell, CarFront, Cable, type LucideIcon,
} from 'lucide-react';

export type NavItem = { href: string; label: string; count?: number };
export type Section = NavItem & { key: string; match: string[]; children?: NavItem[] };

const ICONS: Record<string, LucideIcon> = { home: House, fleet: Car, contracts: FileText, issues: Wrench, accidents: CarFront, expenses: Receipt, reports: ChartColumn };
const EXTRA_ICONS: Record<string, LucideIcon> = { '/users': Users, '/settings': Settings, '/activity': History, '/notifications': Bell, '/integrations': Cable };
const under = (path: string, href: string) => path === href || path.startsWith(href + '/');
const sectionOf = (path: string, secs: Section[]) => secs.find((s) => s.match.some((m) => under(path, m)));

/**
 * هيكل الموظفين: تنقل جانبي هادئ (الأقسام، ثم الإدارة)، وشريط علوي مختصر بأماكن ثابتة،
 * وتحته صفحات القسم الفرعية إن وُجدت. في الجوال: شريط سفلي بأربعة أقسام و«المزيد».
 */
export function Shell({ sections, extra, tools, account, children, brand, workspace, menuLabel, adminLabel, moreLabel, closeLabel, skipLabel }: {
  sections: Section[]; extra: NavItem[]; tools: ReactNode; account: ReactNode; children: ReactNode; brand: ReactNode; workspace: string;
  menuLabel: string; adminLabel: string; moreLabel: string; closeLabel: string; skipLabel: string;
}) {
  const path = usePathname();
  const [open, setOpen] = useState(false);
  useEffect(() => { setOpen(false); }, [path]);
  useEffect(() => {
    // القوائم المنسدلة (الحساب، الفترة المخصصة): تُغلق بـEscape أو بالضغط خارجها
    const shut = (keep?: Node | null) => document.querySelectorAll<HTMLDetailsElement>('details.acct[open], details.period-custom[open], details.pop[open]').forEach((d) => { if (!keep || !d.contains(keep)) d.open = false; });
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); shut(); } };
    const c = (e: MouseEvent) => shut(e.target as Node);
    window.addEventListener('keydown', k); document.addEventListener('click', c);
    return () => { window.removeEventListener('keydown', k); document.removeEventListener('click', c); };
  }, []);
  const cur = sectionOf(path, sections);
  const extraCur = extra.find((i) => under(path, i.href));
  // ملف السيارة له تبويباته: رابط رجوع بدل صف تنقّل ثانٍ فوقها
  const detail = /^\/vehicles\/\d+$/.test(path) && !!cur;
  const sub = !detail && cur?.children && cur.children.length > 1 ? cur.children : null;
  const subCur = sub ? [...sub].sort((a, b) => b.href.length - a.href.length).find((i) => under(path, i.href)) : null;
  const tabs = sections.slice(0, 4);
  const rest = sections.slice(4);
  const restCount = [...rest, ...extra].reduce((n, i) => n + (i.count ?? 0), 0);
  const count = (n?: number) => (n ? <em className="count">{n}</em> : null);
  const item = (i: NavItem, I: LucideIcon, on: boolean) => (
    <Link key={i.href} href={i.href} className="bar-link" aria-current={on ? 'page' : undefined}><I size={16} strokeWidth={1.75} aria-hidden="true" /><span>{i.label}</span>{count(i.count)}</Link>
  );
  return (
    <div className={`app staff${open ? ' open' : ''}`}>
      <a href="#main" className="skip">{skipLabel}</a>
      <aside className="side" aria-label={menuLabel}>
        <Link href="/dashboard" className="side-brand">{brand}</Link>
        <nav className="bar-nav" aria-label={menuLabel}>{sections.map((s) => item(s, ICONS[s.key] ?? House, cur?.key === s.key))}</nav>
        {extra.length > 0 && <nav className="bar-nav side-extra" aria-label={adminLabel}>{extra.map((i) => item(i, EXTRA_ICONS[i.href] ?? Ellipsis, extraCur?.href === i.href))}</nav>}
        <p className="side-ws">{workspace}</p>
      </aside>
      <div className="stage">
        <header className="top">
          <div className="top-brand"><Link href="/dashboard" className="side-brand">{brand}</Link></div>
          <div className="crumbs">
            {detail
              ? <Link href="/vehicles" className="crumb-back"><ArrowLeft size={15} strokeWidth={1.75} className="flip" aria-hidden="true" />{cur.label}</Link>
              : <span aria-current="page">{cur?.label ?? extraCur?.label ?? ''}</span>}
          </div>
          <div className="top-tools">{tools}</div>
        </header>
        {sub && (
          <nav className="subnav" aria-label={cur!.label}>
            <div className="subnav-in">
              {sub.map((i) => <Link key={i.href} href={i.href} aria-current={subCur?.href === i.href ? 'page' : undefined}>{i.label}{count(i.count)}</Link>)}
            </div>
          </nav>
        )}
        <main className="page enter" id="main" tabIndex={-1} key={path}>{children}</main>
      </div>
      <nav className="tabbar" aria-label={menuLabel}>
        {tabs.map((s) => { const I = ICONS[s.key] ?? House; return <Link key={s.key} href={s.href} className="tab" aria-current={cur?.key === s.key ? 'page' : undefined}><I size={18} strokeWidth={1.75} className="ic" aria-hidden="true" /><span>{s.label}</span>{count(s.count)}</Link>; })}
        <button type="button" className="tab" onClick={() => setOpen(true)} aria-expanded={open} aria-current={(cur && rest.includes(cur)) || extraCur ? 'page' : undefined}><Ellipsis size={18} className="ic" aria-hidden="true" /><span>{moreLabel}</span>{count(restCount)}</button>
      </nav>
      <div className="sheet-wrap" onClick={(e) => { if (e.target === e.currentTarget) setOpen(false); }} aria-hidden={!open}>
        <div className="sheet" role="dialog" aria-modal="true" aria-label={moreLabel}>
          {[...rest, ...extra].map((i) => { const I = ICONS[(i as Section).key] ?? EXTRA_ICONS[i.href] ?? Ellipsis; return <Link key={i.href} href={i.href} className="sheet-row" tabIndex={open ? 0 : -1}><I size={18} strokeWidth={1.75} aria-hidden="true" />{i.label}{count(i.count)}</Link>; })}
          {account}
          <button type="button" className="sheet-row muted" onClick={() => setOpen(false)} tabIndex={open ? 0 : -1}><X size={18} aria-hidden="true" />{closeLabel}</button>
        </div>
      </div>
    </div>
  );
}
