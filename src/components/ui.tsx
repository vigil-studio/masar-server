import { getT } from '@/lib/i18n';
import Link from 'next/link';
import type { ReactNode } from 'react';
import { ArrowLeft } from 'lucide-react';

/** رأس كل صفحة: العنوان في البداية، والفترة والإجراء في النهاية. */
export function Head({ title, sub, crumbs, actions }: { title: string; sub?: ReactNode; crumbs?: { href: string; label: string }[]; actions?: ReactNode }) {
  return (
    <div className="phead">
      <div className="phead-t">
        {crumbs && (
          crumbs.map((c) => <Link key={c.href} href={c.href} className="back"><ArrowLeft size={15} className="flip" aria-hidden="true" />{c.label}</Link>)
        )}
        <h1>{title}</h1>
        {sub && <div className="phead-sub">{sub}</div>}
      </div>
      {actions && <div className="phead-tools actions">{actions}</div>}
    </div>
  );
}

/**
 * تغيير من قيمة إلى قيمة: السهم يشير دائمًا إلى القيمة الجديدة في اللغتين.
 * كل قيمة معزولة الاتجاه، فلا تنقلب القيم اللاتينية أو الأرقام داخل النص العربي.
 */
export function Change({ from, to, locale }: { from: ReactNode; to: ReactNode; locale: 'ar' | 'en' }) {
  const ar = locale === 'ar';
  return <span className="chg"><bdi>{from}</bdi> <span aria-hidden="true">{ar ? '←' : '→'}</span><span className="sr-only">{ar ? 'إلى' : 'to'}</span> <bdi>{to}</bdi></span>;
}

/** حالة: نقطة بلونها واسمها دائمًا. */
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
  return <span className="vcode"><b>{code}</b>{plate && <small>{plate}</small>}</span>;
}

export async function Tabs({ items }: { items: { href: string; label: string; current: boolean }[] }) {
  const { t } = await getT();
  return (
    <nav className="tabs" aria-label={t('أقسام الصفحة', 'Page sections')}>
      {items.map((i) => (
        <Link key={i.href} href={i.href} aria-current={i.current ? 'page' : undefined}>
          {i.label}
        </Link>
      ))}
    </nav>
  );
}

/** صف حقل: تسمية وقيمة */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div><dt>{label}</dt><dd>{children}</dd></div>;
}

/** رأس لوحة بعنوان وإجراء في النهاية */
export function PanelHead({ id, title, sub, children }: { id?: string; title: ReactNode; sub?: ReactNode; children?: ReactNode }) {
  return <div className="px-h"><h2 id={id}>{title}{sub && <> <span className="px-sub">{sub}</span></>}</h2>{children}</div>;
}
