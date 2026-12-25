import { cut } from '@/lib/text';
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
      <div className="row between">
        <h1>{t('بلاغاتي', 'My issues')}</h1>
        {ctx.perms.has('driver.issues') && <Link className="btn primary small" href="/driver/issues/new">{t('بلاغ جديد', 'New issue')}</Link>}
      </div>
      <section className="panel-x">
        {list.length === 0 ? <Empty title={t('لم ترفع أي بلاغ', 'You have not reported anything')} /> : (
          <ul className="drv-list">{list.map((i) => (
            <li key={i.id}><Link href={`/driver/issues/${i.id}`}>
              <div className="row between"><b className="strong">{lbl(ISSUE_TYPE, i.type, locale)} <bdi className="muted">#{i.number}</bdi></b><Badge tone={STAGE_KIND_TONE[i.stage.kind]}>{locale === 'ar' ? i.stage.nameAr : i.stage.nameEn}</Badge></div>
              <div>{cut(i.description, 90)}</div>
              <div className="small muted">{t('السيارة', 'Vehicle')} {i.vehicle.code} · {fmtTime(i.createdAt, locale)}</div>
            </Link></li>))}
          </ul>
        )}
      </section>
    </>
  );
}
