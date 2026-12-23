import type { VehicleCost } from '@/server/costs';
import { fmtSar } from '@/lib/money';
import { fmtDay, nf, type Locale } from '@/lib/i18n';

export function PerOrderMetric({ c, locale, t, from, to }: { c: VehicleCost; locale: Locale; t: (a: string, e: string) => string; from: string; to: string }) {
  const label = t('تكلفة السيارة لكل طلب، قبل أجور المناديب، شامل الضريبة', 'Vehicle cost per order, before driver wages, incl. VAT');
  const N = nf(locale);
  if (c.orders.status === 'OK' && c.perOrder != null) {
    return (
      <div className="metric" data-testid="per-order">
        <div className="label">{label}</div>
        <div className="value">{fmtSar(c.perOrder, locale, false)} <small>{t('ر.س', 'SAR')}</small></div>
        <div className="eq">{fmtSar(c.orders.net, locale, false)} ÷ {N.format(c.orders.matched)} {t('طلب مطابق', 'matched orders')} · {fmtDay(from, locale)} – {fmtDay(c.orders.through ?? to, locale)}</div>
        <div className="tiny" style={{ color: '#8f8a7d', marginTop: 6 }}>{t('ليس ربحًا ولا تكلفة تشغيل الشركة الكاملة ولا وفرًا محققًا.', 'Not profit, not total company operating cost, not realised savings.')}</div>
      </div>
    );
  }
  const title = c.orders.status === 'NO_ORDERS' ? t('لا توجد طلبات', 'No orders') : c.orders.status === 'NO_REPORT' ? t('لا يوجد تقرير طلبات', 'No order report') : t('بيانات الطلبات ناقصة', 'Orders data incomplete');
  return (
    <div className="metric missing" data-testid="per-order">
      <div className="label">{label}</div>
      <div className="value">{title}</div>
      {c.orders.status === 'NO_ORDERS' && <div className="eq">{t('التقرير يغطي الفترة ولا توجد طلبات مطابقة لهذه السيارة.', 'Reports cover the period and no orders match this vehicle.')}</div>}
      {c.orders.reasons.length > 0 && (
        <ul>{c.orders.reasons.map((r, i) => <li key={i}>{locale === 'ar' ? r.ar : r.en}</li>)}</ul>
      )}
      {c.orders.matched > 0 && <div className="eq mt-s">{t(`طلبات مطابقة حتى الآن: ${N.format(c.orders.matched)} — لا تُستخدم لحساب مؤشر جزئي.`, `Matched so far: ${c.orders.matched} — not used for a partial indicator.`)}</div>}
    </div>
  );
}

export function CostBreakdown({ c, locale, t }: { c: VehicleCost; locale: Locale; t: (a: string, e: string) => string }) {
  const rows = [
    [t('الإيجار', 'Rent'), c.rent],
    [t('الوقود', 'Fuel'), c.fuel],
    [t('إصلاح غير مشمول', 'Non-covered repair'), c.repair],
    [t('مصاريف أخرى', 'Other expenses'), c.other],
  ] as const;
  return (
    <div>
      <table>
        <tbody>
          {rows.map(([l, v]) => <tr key={l}><td>{l}</td><td className="num">{fmtSar(v, locale)}</td></tr>)}
          <tr><td className="strong">{t('إجمالي المصاريف المعتمدة', 'Approved expenses')}</td><td className="num strong">{fmtSar(c.expenses, locale)}</td></tr>
          <tr><td>{t('التسويات المعتمدة (خصم/استرداد)', 'Approved settlements')}</td><td className="num">{c.settlements ? '− ' + fmtSar(c.settlements, locale) : fmtSar(0, locale)}</td></tr>
        </tbody>
        <tfoot>
          <tr><td>{t('صافي التكلفة', 'Net cost')}</td><td className="num">{fmtSar(c.net, locale)}</td></tr>
        </tfoot>
      </table>
      <p className="tiny muted mt-s">{t('المبالغ شاملة الضريبة. المصاريف تُنسب لفترة الخدمة وتوزّع على أيامها. غير المعتمد لا يُحسب.', 'Amounts include VAT. Expenses are attributed to their service period and spread across its days. Unapproved items are not counted.')}</p>
      {(c.pending.count > 0 || c.returned.count > 0) && (
        <div className="notice warn small mt-s">
          {c.pending.count > 0 && <div>{t(`بانتظار الاعتماد (غير محسوب): ${c.pending.count} بقيمة ${fmtSar(c.pending.amount, 'ar')}`, `Pending (not counted): ${c.pending.count} worth ${fmtSar(c.pending.amount, 'en')}`)}</div>}
          {c.returned.count > 0 && <div>{t(`معاد للمراجعة (غير محسوب حتى يُعتمد تصحيحه): ${c.returned.count} بقيمة ${fmtSar(c.returned.amount, 'ar')}`, `Returned for review (not counted until corrected): ${c.returned.count} worth ${fmtSar(c.returned.amount, 'en')}`)}</div>}
        </div>
      )}
    </div>
  );
}

export function fmtDuration(ms: number, locale: Locale) {
  const h = Math.round(ms / 3600_000);
  if (h < 48) return locale === 'ar' ? `${h} ساعة` : `${h} h`;
  const d = Math.floor(h / 24), r = h % 24;
  return locale === 'ar' ? `${d} يوم${r ? ` و${r} ساعة` : ''}` : `${d} d${r ? ` ${r} h` : ''}`;
}
