import Link from 'next/link';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { ISSUE_TYPE, STAGE_KIND_TONE, lbl } from '@/lib/labels';
import { Badge, Empty } from '@/components/ui';

export default async function MyIssues() {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const list = ctx.perms.has('driver.issues') ? await prisma.issue.findMany({ where: { reporterId: ctx.user.id }, include: { vehicle: true, stage: true }, orderBy: { createdAt: 'desc' } }) : [];
  return (
    <>
      <div className="row between" style={{ marginBottom: 12 }}>
        <h1 style={{ fontSize: 20, margin: 0 }}>{t('بلاغاتي', 'My issues')}</h1>
        {ctx.perms.has('driver.issues') && <Link className="btn primary small" href="/driver/issues/new">{t('بلاغ جديد', 'New issue')}</Link>}
      </div>
      {list.length === 0 ? <Empty title={t('لا توجد بلاغات', 'No issues')} /> : (
        <ul className="drv-list">{list.map((i) => (
          <li key={i.id}><Link href={`/driver/issues/${i.id}`}>
            <div className="row between"><b>#{i.number} · {i.vehicle.code}</b><Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></div>
            <div className="small">{lbl(ISSUE_TYPE, i.type, locale)} — {i.description.slice(0, 70)}</div>
            <div className="tiny muted">{fmtTime(i.createdAt, locale)}</div>
          </Link></li>))}
        </ul>
      )}
    </>
  );
}
