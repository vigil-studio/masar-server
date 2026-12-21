'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

export function DriverNav({ items }: { items: { href: string; label: string }[] }) {
  const p = usePathname();
  return (
    <nav className="drv-nav" aria-label="driver">
      {items.map((i) => {
        const cur = i.href === '/driver' ? p === '/driver' : p.startsWith(i.href);
        return <Link key={i.href} href={i.href} aria-current={cur ? 'page' : undefined}>{i.label}</Link>;
      })}
    </nav>
  );
}
