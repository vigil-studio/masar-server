import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { ISSUE_TYPE, STAGE_KIND_TONE, COVERAGE, lbl } from '@/lib/labels';
import { Badge, Empty, Head, VCode } from '@/components/ui';

export default async function Issues({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  const canAll = ctx.perms.has('issues.view');
  if (!canAll && !ctx.perms.has('issues.manage')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const view = sp.view ?? 'open';
  const where = {
    companyId: ctx.user.companyId,
    ...(canAll ? {} : { assigneeId: ctx.user.id }),
    ...(view === 'open' ? { stage: { kind: { in: ['OPEN', 'WORKING'] } } } : view === 'mine' ? { assigneeId: ctx.user.id } : view === 'closed' ? { stage: { kind: { in: ['CLOSED', 'CANCELLED'] } } } : {}),
    ...(sp.type ? { type: sp.type } : {}),
  };
  const list = await prisma.issue.findMany({ where, include: { vehicle: true, stage: true, assignee: true, reporter: true }, orderBy: { updatedAt: 'desc' }, take: 200 });
  const tabs = [['open', t('المفتوحة', 'Open')], ['mine', t('المسندة لي', 'Assigned to me')], ['closed', t('المغلقة والملغاة', 'Closed & cancelled')], ['all', t('الكل', 'All')]];
  return (
    <>
      <Head title={t('البلاغات', 'Issues')} sub={t('يمكن إسناد البلاغ لأي مسؤول مخوّل. الحالة التشغيلية لا تتغير تلقائيًا من نص البلاغ.', 'Issues can be assigned to any authorised user. Vehicle status never changes automatically from issue text.')} actions={ctx.perms.has('issues.manage') && <Link className="btn primary" href="/issues/new">{t('تسجيل بلاغ', 'Log issue')}</Link>} />
      <div className="row between" style={{ marginBottom: 12 }}>
        <div className="pill-filter">{tabs.map(([k, l]) => <Link key={k} href={`/issues?view=${k}${sp.type ? `&type=${sp.type}` : ''}`} aria-current={view === k ? 'true' : undefined}>{l}</Link>)}</div>
        <form method="get" className="row"><input type="hidden" name="view" value={view} />
          <select name="type" defaultValue={sp.type ?? ''} aria-label={t('النوع', 'Type')} style={{ width: 170 }}><option value="">{t('كل الأنواع', 'All types')}</option>{Object.keys(ISSUE_TYPE).map((k) => <option key={k} value={k}>{lbl(ISSUE_TYPE, k, locale)}</option>)}</select>
          <button className="btn small">{t('تصفية', 'Filter')}</button></form>
      </div>
      <section className="card flush">
        {list.length === 0 ? <Empty title={t('لا توجد بلاغات', 'No issues')} /> : <div className="table-wrap"><table>
          <thead><tr><th>#</th><th>{t('السيارة', 'Vehicle')}</th><th>{t('النوع', 'Type')}</th><th>{t('الوصف', 'Description')}</th><th>{t('المرحلة', 'Stage')}</th><th className="hide-m">{t('المسؤول', 'Assignee')}</th><th className="hide-m">{t('آخر تحديث', 'Updated')}</th></tr></thead>
          <tbody>{list.map((i) => (
            <tr key={i.id}>
              <td><Link className="rowlink" href={`/issues/${i.id}`}>#{i.number}</Link></td>
              <td><VCode code={i.vehicle.code} /></td>
              <td className="small">{lbl(ISSUE_TYPE, i.type, locale)}{i.unusable && <div><Badge tone="bad">{t('لا تصلح للاستخدام', 'Unusable')}</Badge></div>}</td>
              <td className="small">{i.description.slice(0, 80)}<div className="muted tiny">{lbl(COVERAGE, i.coverage, locale)}</div></td>
              <td><Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></td>
              <td className="small hide-m">{i.assignee?.name ?? <span className="muted">{t('غير مسند', 'Unassigned')}</span>}</td>
              <td className="small hide-m">{fmtTime(i.updatedAt, locale)}</td>
            </tr>))}</tbody></table></div>}
      </section>
    </>
  );
}
