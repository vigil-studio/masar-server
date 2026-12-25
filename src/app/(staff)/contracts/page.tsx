import { arDays, enDays } from '@/lib/text';
import { canSeeRent } from '@/lib/perms';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { todayRiyadh, daysInclusive } from '@/lib/time';
import { PRICING, lbl } from '@/lib/labels';
import { fmtSar } from '@/lib/money';
import { Empty, Head, Tabs } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { paging, flat } from '@/lib/paging';
import { saveOfficeAction } from '@/app/actions/contracts';

export default async function Contracts({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('contracts.view')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const tab = sp.tab === 'offices' ? 'offices' : 'contracts';
  const cid = ctx.user.companyId;
  const today = todayRiyadh();
  const manage = ctx.perms.has('contracts.manage'), showRent = canSeeRent(ctx.perms);
  const q = (sp.q ?? '').trim().slice(0, 60);
  const archived = sp.archived === '1', archivedCount = await prisma.contract.count({ where: { companyId: cid, archived: true } });
  const cw = { companyId: cid, archived, ...(q ? { OR: [{ number: { contains: q } }, { office: { name: { contains: q } } }, { vehicles: { some: { vehicle: { code: q } } } }] } : {}) };
  // السارية والقادمة أولًا (الأقرب انتهاءً)، ثم المنتهية من الأحدث
  const order = (await prisma.contract.findMany({ where: cw, select: { id: true, endDate: true, startDate: true, alertDays: true } }))
    .map((c) => ({ id: c.id, end: c.endDate, r: c.endDate < today ? 3 : c.startDate > today ? 2 : daysInclusive(today, c.endDate) - 1 <= c.alertDays ? 0 : 1 }))
    .sort((a, b) => a.r - b.r || (a.r === 3 ? b.end.localeCompare(a.end) : a.end.localeCompare(b.end)) || a.id - b.id);
  const pg = paging(sp, order.length, 40), ids = order.slice(pg.skip, pg.skip + pg.take).map((c) => c.id);
  const count = (r: number) => order.filter((c) => c.r === r).length;
  const contracts = (await prisma.contract.findMany({ where: { id: { in: ids } }, include: { office: true, vehicles: { include: { vehicle: true } } } })).sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  const offices = await prisma.rentalOffice.findMany({ where: { companyId: cid }, include: { _count: { select: { contracts: true } } }, orderBy: { name: 'asc' } });
  // السؤال هنا «ما الذي ينتهي قريبًا؟»، فالمدة هي العمود الأوضح
  const left = (c: (typeof contracts)[number]) => daysInclusive(today, c.endDate) - 1;
  const phase = (c: (typeof contracts)[number]) => (c.endDate < today ? 'ended' : c.startDate > today ? 'future' : left(c) <= c.alertDays ? 'soon' : 'on');
  const groups = ([['soon', t('تنتهي قريبًا', 'Ending soon')], ['on', t('سارية', 'Running')], ['future', t('لم تبدأ', 'Not started')], ['ended', t('منتهية', 'Ended')]] as const).map(([k, l], i) => [k, l, contracts.filter((c) => phase(c) === k), count([0, 1, 2, 3][i])] as const);
  const row = (c: (typeof contracts)[number]) => {
    const p = phase(c), n = left(c);
    const span = Math.max(daysInclusive(c.startDate, c.endDate), 1);
    const done = p === 'ended' ? 100 : p === 'future' ? 0 : Math.min(100, Math.max(0, (daysInclusive(c.startDate, today) / span) * 100));
    const rents = [...new Set(c.vehicles.map((v) => v.rentAmount))].sort((a, b) => a - b);
    return (
      <div key={c.id} className={`lrow ct ${p === 'soon' ? 'soon' : ''}`}>
        <div className="ct-main"><Link href={`/contracts/${c.id}`}><b><bdi>{c.number}</bdi></b></Link><small>{c.office.name}</small></div>
        <div className="ct-term">
          <b>{p === 'ended' ? t('منتهٍ', 'Ended') : p === 'future' ? t('لم يبدأ', 'Not started') : n === 0 ? t('ينتهي اليوم', 'Ends today') : t(`باقي ${arDays(n)}`, `${enDays(n)} left`)}</b>
          <span className="term" role="img" aria-label={t(`مضى ${Math.round(done)}٪ من مدة العقد`, `${Math.round(done)}% of the term elapsed`)}><i style={{ inlineSize: `${done}%` }} /></span>
          <small>{t(`من ${fmtDay(c.startDate, 'ar')} إلى ${fmtDay(c.endDate, 'ar')}`, `${fmtDay(c.startDate, 'en')} to ${fmtDay(c.endDate, 'en')}`)}</small>
        </div>
        <div className="ct-rent"><b>{!showRent ? lbl(PRICING, c.pricingBasis, locale) : rents.length ? `${rents.length > 1 ? t('من ', 'from ') : ''}${fmtSar(rents[0], locale)}` : '—'}</b><small>{t('للسيارة', 'per vehicle')} · {lbl(PRICING, c.pricingBasis, locale)}</small>{!c.pricingConfirmed && <small className="warn-t">{t('التسعير يحتاج تأكيدًا', 'Pricing needs confirmation')}</small>}</div>
        <div className="ct-cars">{c.vehicles.map((v) => <Link key={v.id} className="num-link" href={`/vehicles/${v.vehicleId}?tab=contract`} aria-label={t(`عقد السيارة ${v.vehicle.code}`, `Contract of vehicle ${v.vehicle.code}`)}>{v.vehicle.code}</Link>)}</div>
      </div>
    );
  };
  return (
    <>
      <Head title={t('العقود', 'Contracts')} actions={manage && tab === 'contracts' && <Link className="btn primary small" href="/contracts/new">{t('عقد جديد', 'New contract')}</Link>} />
      <Tabs items={[{ href: '/contracts', label: t('العقود', 'Contracts'), current: tab === 'contracts' && !archived }, ...(archivedCount || archived ? [{ href: '/contracts?archived=1', label: t(`المؤرشفة (${archivedCount})`, `Archived (${archivedCount})`), current: tab === 'contracts' && archived }] : []), { href: '/contracts?tab=offices', label: t('مكاتب التأجير', 'Rental offices'), current: tab === 'offices' }]} />
      {tab === 'contracts' && (order.length > 20 || q) && <form method="get" className="toolbar" role="search">{archived && <input type="hidden" name="archived" value="1" />}<input type="search" name="q" defaultValue={q} placeholder={t('رقم العقد أو المكتب أو رقم السيارة', 'Contract, office or vehicle number')} aria-label={t('بحث في العقود', 'Search contracts')} style={{ maxWidth: 360 }} /><button className="btn small">{t('بحث', 'Search')}</button></form>}
      {tab === 'contracts' ? (
        contracts.length === 0 ? <section className="panel-x"><Empty title={t('لا توجد عقود', 'No contracts')} /></section> : (
          <section className="panel-x lst" aria-label={t('العقود', 'Contracts')}>
            <div className="lrow rhead ct" aria-hidden="true"><span>{t('العقد والمكتب', 'Contract and office')}</span><span>{t('المدة المتبقية', 'Time left')}</span><span>{t('الإيجار', 'Rent')}</span><span>{t('السيارات', 'Vehicles')}</span></div>
            {groups.map(([k, title, list, n]) => list.length > 0 && (
              <div key={k}><h2 className="lst-g">{title} <span>{n}</span></h2>{list.map(row)}</div>
            ))}
            <Pager p={pg} path="/contracts" sp={sp} t={t} />
          </section>
        )
      ) : (
        <div className="grid g-side">
          <section className="card flush">
            <div className="table-wrap"><table>
              <thead><tr><th>{t('المكتب', 'Office')}</th><th>{t('التواصل', 'Contact')}</th><th className="num">{t('العقود', 'Contracts')}</th></tr></thead>
              <tbody>{offices.map((o) => <tr key={o.id}><td className="strong">{o.name}</td><td className="small">{o.contact} <span className="ltr">{o.phone}</span> <span className="ltr">{o.email}</span></td><td className="num">{o._count.contracts}</td></tr>)}</tbody>
            </table></div>
          </section>
          {manage && (
            <section className="card">
              <h2>{t('إضافة مكتب تأجير', 'Add rental office')}</h2>
              <ActionForm action={saveOfficeAction} submit={t('حفظ', 'Save')}>
                <div className="stack">
                  <input name="name" placeholder={t('اسم المكتب', 'Office name')} aria-label={t('اسم المكتب', 'Office name')} required />
                  <input name="contact" placeholder={t('اسم المسؤول', 'Contact person')} aria-label={t('اسم المسؤول', 'Contact person')} />
                  <input name="phone" placeholder={t('الهاتف', 'Phone')} aria-label={t('الهاتف', 'Phone')} dir="ltr" />
                  <input name="email" type="email" placeholder={t('البريد', 'Email')} aria-label={t('البريد', 'Email')} dir="ltr" />
                  <textarea name="notes" placeholder={t('ملاحظات', 'Notes')} aria-label={t('ملاحظات', 'Notes')} />
                </div>
              </ActionForm>
            </section>
          )}
        </div>
      )}
    </>
  );
}
