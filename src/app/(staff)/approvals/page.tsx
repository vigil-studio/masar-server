import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { fmtSar } from '@/lib/money';
import { SETTLE_KIND, SOURCE, lbl } from '@/lib/labels';
import { Empty, Field, Head, PanelHead, VCode } from '@/components/ui';
import { Num } from '@/components/CostChart';
import { TriangleAlert } from 'lucide-react';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { Decide } from '@/components/Decide';
import { decideExpenseAction, bulkApproveAction, decideSettlementAction } from '@/app/actions/expenses';
import { decideEstimateAction } from '@/app/actions/issues';

export default async function Approvals({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (ctx.kind !== 'OWNER') notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const cid = ctx.user.companyId;
  const estimates = await prisma.repairEstimate.findMany({ where: { status: 'PENDING', issue: { companyId: cid } }, include: { issue: { include: { vehicle: true } } }, orderBy: { createdAt: 'asc' } });
  const pend = { companyId: cid, status: 'PENDING' };
  // الوقود قد يكون بالمئات يوميًا: يُجلب بالصفحات. والبقية تُراجع واحدًا واحدًا.
  const fuelWhere = { ...pend, source: 'FUEL_PROVIDER' };
  const fuelAgg = await prisma.expense.aggregate({ where: fuelWhere, _count: true, _sum: { total: true } });
  const fpg = paging(sp, fuelAgg._count, 100, 'fp');
  const fuel = await prisma.expense.findMany({ where: fuelWhere, include: { vehicle: true, fuelTx: { select: { conflictState: true } } }, orderBy: [{ serviceStart: 'asc' }, { id: 'asc' }], skip: fpg.skip, take: fpg.take });
  const others = await prisma.expense.findMany({ where: { ...pend, source: { not: 'FUEL_PROVIDER' } }, include: { category: true, vehicle: true, allocations: { include: { vehicle: true } } }, orderBy: [{ serviceStart: 'asc' }, { id: 'asc' }] });
  const settlements = await prisma.settlement.findMany({ where: { companyId: cid, status: 'PENDING' }, include: { vehicle: true } });
  const estById = new Map((await prisma.repairEstimate.findMany({ where: { id: { in: others.map((e) => e.estimateId).filter(Boolean) as number[] } } })).map((e) => [e.id, e]));
  const demo = (await prisma.company.findUniqueOrThrow({ where: { id: cid }, select: { isDemo: true } })).isDemo;
  const total = estimates.length + others.length + fuelAgg._count + settlements.length;
  return (
    <>
      <Head title={t('بانتظار الاعتماد', 'Awaiting approval')} sub={t(`${total} بانتظار قرارك. لا شيء يُحسب في التكلفة قبل اعتمادك.`, `${total} awaiting your decision. Nothing counts as cost before you approve.`)} />
      {total === 0 && <section className="card"><Empty title={t('لا يوجد ما ينتظر اعتمادك', 'Nothing awaiting your approval')} /></section>}
      {estimates.length > 0 && (
        <section className="panel-x sect lst" id="estimates" aria-labelledby="es-t">
          <PanelHead id="es-t" title={t('تقديرات إصلاح غير مشمول', 'Non-covered repair estimates')} sub={estimates.length} />
          {estimates.map((e) => (
            <div key={e.id} className="item">
              <div><b>{t(`السيارة ${e.issue.vehicle.code}`, `Vehicle ${e.issue.vehicle.code}`)}، {fmtSar(e.amount, locale)}</b><p>{e.note}</p><small className="muted"><Link className="link" href={`/issues/${e.issueId}`}>{t('بلاغ', 'Issue')} #{e.issue.number}</Link> · {fmtTime(e.createdAt, locale)}</small></div>
              <Decide action={decideEstimateAction} idName="estimateId" id={e.id} t={t} noteName="reason" />
            </div>))}
        </section>
      )}
      {others.length > 0 && (() => {
        const kind = ['overrun', 'nodoc'].includes(sp.k) ? sp.k : 'all';
        const shown = others.filter((e) => kind === 'all' || (kind === 'overrun' ? e.overrun : e.docAttachmentId == null));
        const sel = shown.find((e) => e.id === Number(sp.e)) ?? shown[0] ?? null;
        const est = sel?.estimateId ? estById.get(sel.estimateId) : null;
        const qs = (o: Record<string, string>) => `/approvals?${new URLSearchParams({ ...(kind !== 'all' ? { k: kind } : {}), ...o })}`;
        const day = (e: (typeof others)[number]) => `${fmtDay(e.serviceStart, locale)}${e.serviceEnd !== e.serviceStart ? ` – ${fmtDay(e.serviceEnd, locale)}` : ''}`;
        return (
          <div className="ap sect" id="expenses">
            <section className="panel-x ap-side" aria-labelledby="ap-t">
              <PanelHead id="ap-t" title={t('مصاريف بانتظار قرارك', 'Expenses awaiting you')}><span className="px-sub">{fmtSar(others.reduce((a, e) => a + e.total, 0), locale)}</span></PanelHead>
              <nav className="chips" aria-label={t('تصفية', 'Filter')}>
                {([['all', t('الكل', 'All'), others.length], ['overrun', t('فوق التقدير', 'Over estimate'), others.filter((e) => e.overrun).length], ['nodoc', t('بلا مستند', 'No document'), others.filter((e) => e.docAttachmentId == null).length]] as [string, string, number][])
                  .filter(([k, , n]) => k === 'all' || n > 0)
                  .map(([k, l, n]) => <Link key={k} className="chip" scroll={false} href={`/approvals?${new URLSearchParams(k !== 'all' ? { k } : {})}`} aria-current={kind === k ? 'true' : undefined}>{l} <b>{n}</b></Link>)}
              </nav>
              <div className="ap-list">
                {shown.map((e) => (
                  <Link key={e.id} href={qs({ e: String(e.id) }) + '#ap-detail'} className="ap-item" scroll={false} aria-current={sel?.id === e.id ? 'true' : undefined}>
                    <span className="ap-l"><b>{locale === 'ar' ? e.category.nameAr : e.category.nameEn} <span>{e.vehicle ? t(`السيارة ${e.vehicle.code}`, `Vehicle ${e.vehicle.code}`) : t('مشترك', 'Shared')}</span></b><small>{day(e)}</small></span>
                    <span className="ap-r"><b dir="ltr">{fmtSar(e.total, locale, false)}</b>{e.overrun ? <small className="warn-t"><TriangleAlert size={13} aria-hidden="true" />{t('فوق التقدير', 'Over estimate')}</small> : e.docAttachmentId == null ? <small>{t('بلا مستند', 'No document')}</small> : null}</span>
                  </Link>
                ))}
              </div>
            </section>
            <div className="ap-detail" id="ap-detail">
              {sel && (
                <article className="panel-x ap-card" key={sel.id}>
                  <header className="ap-head">
                    <div><h2>{locale === 'ar' ? sel.category.nameAr : sel.category.nameEn}</h2><p><Link className="link" href={`/expenses/${sel.id}`}>{sel.description}</Link></p></div>
                    <div className="ap-amount"><b><Num>{fmtSar(sel.total, locale, false)}</Num><small>{t('ر.س', 'SAR')}</small></b><small>{t('منها ضريبة', 'incl. VAT')} {fmtSar(sel.vat, locale, false)}</small></div>
                  </header>
                  {sel.overrun && est && (
                    <div className="overrun-box"><b>{t('الفاتورة أعلى من التقدير المعتمد', 'Invoice is above the approved estimate')}</b>
                      <dl>
                        <div><dt>{t('التقدير', 'Estimate')}</dt><dd><Num>{fmtSar(est.amount, locale, false)}</Num></dd></div>
                        <div><dt>{t('الفاتورة', 'Invoice')}</dt><dd><Num>{fmtSar(sel.total, locale, false)}</Num></dd></div>
                        <div><dt>{t('الفرق', 'Difference')}</dt><dd><Num>+{fmtSar(sel.total - est.amount, locale, false)}</Num></dd></div>
                      </dl></div>
                  )}
                  <dl className="fields">
                    <Field label={t('السيارة', 'Vehicle')}>{sel.vehicle ? <Link href={`/vehicles/${sel.vehicleId}`}>{t(`السيارة ${sel.vehicle.code}`, `Vehicle ${sel.vehicle.code}`)}</Link> : <>{t('مشترك:', 'Shared:')} {sel.allocations.map((x) => `${x.vehicle.code} (${fmtSar(x.total, locale, false)})`).join('، ')}</>}</Field>
                    <Field label={t('فترة الخدمة', 'Service period')}>{day(sel)}</Field>
                    <Field label={t('المستند', 'Document')}>{sel.docAttachmentId != null ? <a href={`/api/files/${sel.docAttachmentId}`} target="_blank" rel="noopener">{t('فتح المستند', 'Open document')}</a> : <>{t('بلا مستند', 'No document')}{sel.docException && <small>{sel.docException}</small>}</>}</Field>
                    <Field label={t('المصدر', 'Source')}>{lbl(SOURCE, sel.source, locale)}</Field>
                  </dl>
                  <Decide action={decideExpenseAction} idName="id" id={sel.id} rev={sel.rev} t={t} small={false} overrun={sel.overrun && est ? t(`أوافق صراحة على تجاوز التقدير (${fmtSar(est.amount, 'ar')}) بمبلغ ${fmtSar(sel.total - est.amount, 'ar')}`, `I explicitly approve exceeding the estimate (${fmtSar(est.amount, 'en')}) by ${fmtSar(sel.total - est.amount, 'en')}`) : undefined} />
                </article>
              )}
            </div>
          </div>
        );
      })()}
      {settlements.length > 0 && (
        <section className="panel-x sect lst" id="settlements" aria-labelledby="se-t">
          <PanelHead id="se-t" title={t('تسويات بانتظار الاعتماد', 'Settlements awaiting approval')} sub={settlements.length} />
          {settlements.map((s) => (
            <div key={s.id} className="item">
              <div><b>{t(`السيارة ${s.vehicle.code}`, `Vehicle ${s.vehicle.code}`)}، {lbl(SETTLE_KIND, s.kind, locale)} <Num>−{fmtSar(s.amount, locale, false)}</Num> {t('ر.س', 'SAR')}</b><p>{s.source} — {s.reason}</p><small className="muted">{fmtDay(s.serviceStart, locale)} – {fmtDay(s.serviceEnd, locale)}</small></div>
              <Decide action={decideSettlementAction} idName="id" id={s.id} t={t} />
            </div>))}
        </section>
      )}
      {fuel.length > 0 && (
        <section className="card" id="fuel">
          <h2>{demo ? t('عمليات وقود من المزوّد التجريبي', 'Fuel records from the demo provider') : t('عمليات وقود من المزوّد', 'Fuel records from the provider')} <span className="muted small">({fuelAgg._count})</span></h2>
          <p className="small muted">{demo ? t('سجلات تجريبية. راجعها ثم اعتمد المحدد.', 'Demo records. Review, then approve the selected.') : t('راجعها ثم اعتمد المحدد.', 'Review, then approve the selected.')}{fpg.pages > 1 && <> {t(`الاعتماد يشمل المحدد في هذه الصفحة فقط. المجموع كله ${fmtSar(fuelAgg._sum.total ?? 0, 'ar')}.`, `Approval covers only the selected rows on this page. All pages total ${fmtSar(fuelAgg._sum.total ?? 0, 'en')}.`)}</>}</p>
          <ActionForm action={bulkApproveAction} submit={t('اعتماد المحدد', 'Approve selected')} keepOnSuccess>
            <div className="table-wrap"><table>
              <thead><tr><th><span className="sr-only">{t('تحديد', 'Select')}</span></th><th>{t('السيارة', 'Vehicle')}</th><th>{t('اليوم', 'Day')}</th><th>{t('الوصف', 'Description')}</th><th className="num">{t('المبلغ', 'Amount')}</th></tr></thead>
              <tbody>{fuel.map((e) => <tr key={e.id}><td><input type="checkbox" name="ids" value={`${e.id}:${e.rev}`} disabled={e.fuelTx?.conflictState === 'OPEN'} defaultChecked={sp.type === 'fuel' && e.fuelTx?.conflictState !== 'OPEN'} aria-label={`${e.vehicle?.code} ${e.serviceStart}`} /></td><td><VCode code={e.vehicle?.code ?? '—'} /></td><td className="small">{fmtDay(e.serviceStart, locale)}</td><td className="small">{e.description}{e.fuelTx?.conflictState === 'OPEN' && <div className="warn-t">{t('تعارض محتمل مع سجل آخر:', 'Possible conflict with another record:')} <Link className="link" href="/integrations#conflicts">{t('احسمه أولًا', 'resolve first')}</Link></div>}</td><td className="num">{fmtSar(e.total, locale)}</td></tr>)}</tbody>
            </table></div>
          </ActionForm>
          <Pager p={fpg} path="/approvals" sp={sp} t={t} k="fp" />
        </section>
      )}
    </>
  );
}
