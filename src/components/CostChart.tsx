import Link from 'next/link';
import { Clock } from 'lucide-react';
import { fmtSar } from '@/lib/money';
import { nf, type Locale } from '@/lib/i18n';

type TT = (a: string, e: string) => string;
type Sums = { rent: number; fuel: number; repair: number; other: number; settlements: number };
export type PartKey = 'rent' | 'fuel' | 'repair' | 'other';

export function costParts(s: Omit<Sums, 'settlements'>, t: TT): { k: PartKey; l: string; v: number }[] {
  return [
    { k: 'rent', l: t('الإيجار', 'Rent'), v: s.rent }, { k: 'fuel', l: t('الوقود', 'Fuel'), v: s.fuel },
    { k: 'repair', l: t('الإصلاح', 'Repair'), v: s.repair }, { k: 'other', l: t('مصاريف أخرى', 'Other'), v: s.other },
  ];
}
export const grossOf = (s: Omit<Sums, 'settlements'>) => s.rent + s.fuel + s.repair + s.other;

/** رقم معزول الاتجاه: السالب يبقى قبل الرقم في العربية */
export function Num({ children }: { children: React.ReactNode }) { return <bdi dir="ltr">{children}</bdi>; }

/** شريط تركيب مكدّس. لون الفئة ثابت في كل الشاشات، والخصومات لا تدخل فيه أبدًا. */
export function CostBar({ s, t, scale = 1, label }: { s: Omit<Sums, 'settlements'>; t: TT; scale?: number; label?: string }) {
  const parts = costParts(s, t); const gross = grossOf(s);
  return (
    <span className={`sbar ${gross ? '' : 'none'}`} role={label ? 'img' : undefined} aria-label={label} aria-hidden={label ? undefined : true}>
      <span className="sbar-in" style={{ inlineSize: `${gross ? scale * 100 : 0}%` }}>
        {parts.filter((p) => p.v > 0).map((p) => <i key={p.k} className={`c-${p.k}`} style={{ flex: `${p.v} 0 0` }} />)}
      </span>
    </span>
  );
}

/**
 * توزيع التكلفة حسب البند. الصافي يظهر أعلى اللوحة، ولا يُكرر هنا إلا إذا وُجد خصم:
 * عندها تُكتب المعادلة كاملة (إجمالي البنود، ناقص التسويات، يساوي الصافي).
 */
export function CostChart({ s, net, locale, t, href }: { s: Sums; net: number; locale: Locale; t: TT; href?: string }) {
  const parts = costParts(s, t); const gross = grossOf(s);
  const m = (v: number) => fmtSar(v, locale, false);
  return (
    <figure className="cchart brk">
      <div className="brk-bar"><CostBar s={s} t={t} label={parts.map((p) => `${p.l} ${m(p.v)}`).join('، ')} /></div>
      <ul className="brk-rows">
        {parts.map((p) => {
          const body = <><i className={`sw c-${p.k}`} aria-hidden="true" /><span className="brk-n">{p.l}</span><span className="brk-p">{gross ? `${Math.round((p.v / gross) * 100)}%` : '—'}</span><b className="brk-v" dir="ltr">{m(p.v)}</b></>;
          const cls = `brk-row ${p.v ? '' : 'zero'}`;
          return <li key={p.k} data-k={p.k}>{href ? <Link className={cls} href={href} scroll={false}>{body}</Link> : <div className={cls}>{body}</div>}</li>;
        })}
      </ul>
      {s.settlements !== 0 && (
        <dl className="brk-net">
          <div><dt>{t('إجمالي البنود', 'Total of categories')}</dt><dd><Num>{m(gross)}</Num></dd></div>
          <div className="ded"><dt>{t('خصم التسويات', 'Less settlements')} <small>{t('يُطرح من الإجمالي', 'subtracted from the total')}</small></dt><dd><Num>−{m(s.settlements)}</Num></dd></div>
          <div className="tot"><dt>{t('الصافي المعتمد', 'Approved net')}</dt><dd><Num>{m(net)}</Num><small>{t('ر.س', 'SAR')}</small></dd></div>
        </dl>
      )}
    </figure>
  );
}

/** المصاريف المعلّقة: تُذكر دائمًا بجانب الصافي ولا تدخل فيه. */
export function PendingNote({ p, returned, locale, t, href }: { p: { count: number; amount: number }; returned?: { count: number; amount: number }; locale: Locale; t: TT; href?: string }) {
  const N = nf(locale);
  if (!p.count && !returned?.count) return null;
  return (
    <p className="pend-x"><Clock size={15} strokeWidth={1.75} className="ic" aria-hidden="true" /><span>
      {p.count > 0 && <>{t(`${N.format(p.count)} بانتظار الاعتماد بقيمة ${fmtSar(p.amount, 'ar')}، غير محسوبة في الصافي. `, `${p.count} pending worth ${fmtSar(p.amount, 'en')}, not in the net. `)}</>}
      {!!returned?.count && <>{t(`${N.format(returned.count)} معاد للمراجعة بقيمة ${fmtSar(returned.amount, 'ar')}، غير محسوب حتى يُعتمد تصحيحه. `, `${returned.count} returned for review worth ${fmtSar(returned.amount, 'en')}, not counted until corrected. `)}</>}
      {href && <Link className="link" href={href}>{t('عرض', 'Show')}</Link>}
    </span></p>
  );
}
