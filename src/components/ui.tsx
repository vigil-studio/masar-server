import Link from 'next/link';
import type { ReactNode } from 'react';

export function Head({ title, sub, crumbs, actions }: { title: string; sub?: ReactNode; crumbs?: { href: string; label: string }[]; actions?: ReactNode }) {
  return (
    <div className="head">
      <div>
        {crumbs && (
          <div className="crumbs">
            {crumbs.map((c, i) => (
              <span key={c.href}>
                <Link href={c.href}>{c.label}</Link>
                {i < crumbs.length - 1 ? ' / ' : ''}
              </span>
            ))}
          </div>
        )}
        <h1>{title}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {actions && <div className="actions">{actions}</div>}
    </div>
  );
}

export function Badge({ tone, children, plain }: { tone?: string; children: ReactNode; plain?: boolean }) {
  return <span className={`badge ${tone ?? 'info'}${plain ? ' plain' : ''}`}>{children}</span>;
}

export function Empty({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <div className="empty">
      <b>{title}</b>
      {children}
    </div>
  );
}

export function VCode({ code, plate }: { code: string; plate?: string }) {
  return (
    <span className="row" style={{ gap: 8, flexWrap: 'nowrap' }}>
      <span className="vcode">{code}</span>
      {plate && <span className="plate">{plate}</span>}
    </span>
  );
}

export function Tabs({ items }: { items: { href: string; label: string; current: boolean }[] }) {
  return (
    <nav className="tabs" aria-label="tabs">
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={i.current ? 'page' : undefined}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}
