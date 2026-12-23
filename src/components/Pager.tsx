import Link from 'next/link';
import { withParams, type Paging, type SP } from '@/lib/paging';

/** ترقيم على الخادم: يظهر فقط عند وجود أكثر من صفحة، ويحافظ على المرشحات */
export function Pager({ p, path, sp, t, note, k = 'page' }: { p: Paging; path: string; sp: SP; t: (a: string, e: string) => string; note?: string; k?: string }) {
  if (p.pages <= 1) return null;
  const from = p.skip + 1, to = Math.min(p.total, p.skip + p.size);
  return (
    <nav className="pager" aria-label={t('الصفحات', 'Pages')} data-testid="pager">
      <span className="small muted">{t(`${from}–${to} من ${p.total.toLocaleString('en-US')}`, `${from}–${to} of ${p.total.toLocaleString('en-US')}`)}{note && <> · {note}</>}</span>
      <span className="row">
        {p.page > 1 && <Link className="btn small" rel="prev" href={withParams(path, sp, { [k]: p.page - 1 })}>{t('السابق', 'Previous')}</Link>}
        <span className="small" aria-current="page">{t(`صفحة ${p.page} من ${p.pages}`, `Page ${p.page} of ${p.pages}`)}</span>
        {p.page < p.pages && <Link className="btn small" rel="next" href={withParams(path, sp, { [k]: p.page + 1 })}>{t('التالي', 'Next')}</Link>}
      </span>
    </nav>
  );
}
