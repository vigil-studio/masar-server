import { cut } from '@/lib/text';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { dayOf } from '@/lib/time';
import { ISSUE_TYPE, COVERAGE, lbl } from '@/lib/labels';
import { Empty, Head } from '@/components/ui';
import { AutoSelect } from '@/components/AutoSelect';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';

export default async function Issues({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const canAll = ctx.perms.has('issues.view');
  if (!canAll && !ctx.perms.has('issues.manage')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const view = sp.view ?? 'open';
  const where = {
    companyId: ctx.user.companyId,
    ...(canAll ? {} : { assigneeId: ctx.user.id }),
    ...(view === 'open' ? { stage: { kind: { in: ['OPEN', 'WORKING'] } } } : view === 'mine' ? { assigneeId: ctx.user.id } : view === 'closed' ? { stage: { kind: { in: ['CLOSED', 'CANCELLED'] } } } : {}),
    ...(sp.type ? { type: sp.type } : {}),
  };
  const pg = paging(sp, await prisma.issue.count({ where }), 60);
  const list = await prisma.issue.findMany({ where, include: { vehicle: true, stage: true, assignee: true, accident: { select: { number: true } } }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], skip: pg.skip, take: pg.take });
  const tabs = [['open', t('المفتوحة', 'Open')], ['mine', t('المسندة لي', 'Assigned to me')], ['closed', t('المغلقة والملغاة', 'Closed & cancelled')], ['all', t('الكل', 'All')]];
  const kr: Record<string, number> = { OPEN: 0, WORKING: 1, CLOSED: 2, CANCELLED: 3 };
  const stages = [...new Map(list.map((i) => [i.stageId, i.stage])).values()].sort((a, b) => kr[a.kind] - kr[b.kind] || a.order - b.order);
  return (
    <>
      <Head title={t('البلاغات', 'Issues')} actions={ctx.perms.has('issues.manage') && <Link className="btn primary small" href="/issues/new">{t('تسجيل بلاغ', 'Log issue')}</Link>} />
      <div className="toolbar">
        <nav className="seg" aria-label={t('تصفية', 'Filter')}>{tabs.map(([k, l]) => <Link key={k} href={`/issues?view=${k}${sp.type ? `&type=${sp.type}` : ''}`} aria-current={view === k ? 'true' : undefined}>{l}</Link>)}</nav>
        <form method="get"><input type="hidden" name="view" value={view} />
          <AutoSelect name="type" defaultValue={sp.type ?? ''} aria-label={t('النوع', 'Type')}><option value="">{t('كل الأنواع', 'All types')}</option>{Object.keys(ISSUE_TYPE).map((k) => <option key={k} value={k}>{lbl(ISSUE_TYPE, k, locale)}</option>)}</AutoSelect>
          <noscript><button className="btn small">{t('تصفية', 'Filter')}</button></noscript></form>
      </div>
      <section className="panel-x lst" aria-label={t('البلاغات', 'Issues')}>
        {list.length === 0 ? <Empty title={view === 'open' ? t('لا بلاغات مفتوحة', 'No open issues') : t('لا توجد بلاغات', 'No issues')} /> : stages.map((s) => (
          <div key={s.id} className={`iss-group k-${s.kind.toLowerCase()}`}>
            <h2 className="lst-g"><i className="dot" aria-hidden="true" />{locale === 'ar' ? s.nameAr : s.nameEn} <span>{list.filter((i) => i.stageId === s.id).length}</span></h2>
            <ul className="issue-list with-car">{list.filter((i) => i.stageId === s.id).map((i) => (
              <li key={i.id}>
                <Link className="iss-car" href={`/issues/${i.id}`}>{t(`السيارة ${i.vehicle.code}`, `Vehicle ${i.vehicle.code}`)}</Link>
                <div className="iss-main"><b>{lbl(ISSUE_TYPE, i.type, locale)}{i.unusable && <> <span className="flag">{t('لا تصلح للاستخدام', 'Unusable')}</span></>}</b><p>{cut(i.description, 140)}</p><small className="muted">{i.assignee?.name ?? t('غير مسند', 'Unassigned')} · {lbl(COVERAGE, i.coverage, locale)}{i.accident && ` · ${t('من الحادث', 'From accident')} #${i.accident.number}`}</small></div>
                <span className="iss-meta"><bdi>#{i.number}</bdi><small>{fmtDay(dayOf(i.updatedAt), locale)}</small></span>
              </li>))}</ul>
          </div>
        ))}
      </section>
      <Pager p={pg} path="/issues" sp={sp} t={t} />
    </>
  );
}
