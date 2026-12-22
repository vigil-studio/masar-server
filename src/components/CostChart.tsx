import Link from 'next/link';
import { Clock } from 'lucide-react';
import { fmtSar } from '@/lib/money';
import { nf, type Locale } from '@/lib/i18n';

type TT = (a: string, e: string) => string;
type Totals = { rent: number; fuel: number; repair: number; other: number; settlements: number; net: number };

/** رسم واحد لتوزيع التكلفة: إيجار، وقود، إصلاح، أخرى — ثم التسويات والصافي عند وجودها */
export function CostChart({ s, locale, t, pending, pendingHref }: { s: Totals; locale: Locale; t: TT; pending?: { count: number; amount: number }; pendingHref?: string }) {
  const N = nf(locale);
  const parts = [
    { k: 'rent', l: t('الإيجار', 'Rent'), v: s.rent }, { k: 'fuel', l: t('الوقود', 'Fuel'), v: s.fuel },
    { k: 'repair', l: t('الإصلاح', 'Repair'), v: s.repair }, { k: 'other', l: t('مصاريف أخرى', 'Other'), v: s.other },
  ];
  const gross = parts.reduce((a, p) => a + p.v, 0);
  const pct = (v: number) => (gross ? Math.round((v / gross) * 100) : 0);
  const pend = pending && pending.count > 0 ? (
    <span className="pend"><Clock size={15} aria-hidden="true" />{t(`${N.format(pending.count)} بانتظار الاعتماد غير محسوب: `, `${pending.count} pending, not counted: `)}<b>{fmtSar(pending.amount, locale)}</b></span>
  ) : null;
  return (
    <figure className="cchart">
      <div className="cbar" role="img" aria-label={parts.map((p) => `${p.l} ${fmtSar(p.v, locale, false)}`).join('، ')}>
        {gross > 0 ? parts.filter((p) => p.v > 0).map((p) => <span key={p.k} className={`c-${p.k}`} style={{ flexGrow: p.v }} />) : <span className="c-none" />}
      </div>
      <ul className="ckey">
        {parts.map((p) => (
          <li key={p.k} className={`c-${p.k}`}>
            <span className="ck-l"><i aria-hidden="true" />{p.l}</span>
            <b>{fmtSar(p.v, locale, false)}</b>
            <small>{pct(p.v)}%</small>
          </li>
        ))}
      </ul>
      {s.settlements !== 0 ? (
        <dl className="cnet">
          <div><dt>{t('قبل التسويات', 'Before settlements')}</dt><dd>{fmtSar(gross, locale)}</dd></div>
          <div className="settle"><dt>{t('تسويات مخصومة', 'Settlements deducted')}</dt><dd>−{fmtSar(s.settlements, locale)}</dd></div>
          <div className="net"><dt>{t('الصافي', 'Net')}</dt><dd>{fmtSar(s.net, locale)}</dd></div>
        </dl>
      ) : (
        <dl className="cnet"><div className="net"><dt>{t('الصافي', 'Net')}</dt><dd>{fmtSar(s.net, locale)}</dd></div></dl>
      )}
      {pend && (pendingHref ? <Link href={pendingHref} className="pend-link">{pend}</Link> : pend)}
    </figure>
  );
}
