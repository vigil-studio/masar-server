'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { CarFront, History, TriangleAlert, Wrench } from 'lucide-react';

const ICONS = { car: CarFront, issues: Wrench, accidents: TriangleAlert, history: History };

export function DriverNav({ items, label }: { label: string; items: { href: string; label: string; icon: keyof typeof ICONS }[] }) {
  const p = usePathname();
  return (
    <nav className="drv-nav" aria-label={label}>
      {items.map((i) => {
        const cur = i.href === '/driver' ? p === '/driver' : p.startsWith(i.href);
        const I = ICONS[i.icon];
        return <Link key={i.href} href={i.href} aria-current={cur ? 'page' : undefined}><I size={20} aria-hidden="true" />{i.label}</Link>;
      })}
    </nav>
  );
}
