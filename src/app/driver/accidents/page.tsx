import Link from 'next/link';
import { notFound } from 'next/navigation';
import { driverCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { paging, type SP, flat } from '@/lib/paging';
import { ACCIDENT_STATUS, lbl } from '@/lib/labels';
import { countAccidents, listAccidents } from '@/server/accidents';
import { Badge, Empty } from '@/components/ui';
import { Pager } from '@/components/Pager';

export default async function MyAccidents({ searchParams }: { searchParams: Promise<SP> }) {
  const ctx = await driverCtx();
  if (!ctx.perms.has('driver.accidents')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const pg = paging(sp, await countAccidents(ctx, {}), 20);
  const list = await listAccidents(ctx, {}, pg);
  return (
    <>
      <div className="row between"><h1>{t('حوادثي', 'My accidents')}</h1><Link className="btn primary small" href="/driver/accidents/new">{t('تسجيل حادث', 'Report accident')}</Link></div>
      <section className="panel-x">
        {list.length === 0 ? <Empty title={t('لا حوادث مسجلة منك', 'You have reported no accidents')} /> : (
          <ul className="drv-list">{list.map((a) => (
            <li key={a.id}><Link href={`/driver/accidents/${a.id}`}>
              <div className="row between"><b className="strong">{t('حادث', 'Accident')} <bdi className="muted">#{a.number}</bdi></b><Badge tone={ACCIDENT_STATUS[a.status].tone}>{lbl(ACCIDENT_STATUS, a.status, locale)}</Badge></div>
              <div>{a.place}</div><div className="small muted">{t('السيارة', 'Vehicle')} {a.vehicle.code} · {fmtTime(a.occurredAt, locale)}</div>
            </Link></li>))}</ul>
        )}
      </section>
      <Pager p={pg} path="/driver/accidents" sp={sp} t={t} />
    </>
  );
}
