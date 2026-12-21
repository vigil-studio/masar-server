import Link from 'next/link';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtDay } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { todayRiyadh, daysInclusive } from '@/lib/time';
import { PRICING, lbl } from '@/lib/labels';
import { Badge, Empty, Head, Tabs, VCode } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { saveOfficeAction } from '@/app/actions/contracts';

export default async function Contracts({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('contracts.view')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  const tab = sp.tab === 'offices' ? 'offices' : 'contracts';
  const cid = ctx.user.companyId;
  const today = todayRiyadh();
  const manage = ctx.perms.has('contracts.manage');
  const contracts = await prisma.contract.findMany({ where: { companyId: cid, archived: sp.archived === '1' }, include: { office: true, vehicles: { include: { vehicle: true } } }, orderBy: { endDate: 'asc' } });
  const offices = await prisma.rentalOffice.findMany({ where: { companyId: cid }, include: { _count: { select: { contracts: true } } }, orderBy: { name: 'asc' } });
  return (
    <>
      <Head title={t('العقود ومكاتب التأجير', 'Contracts & rental offices')} actions={manage && tab === 'contracts' && <Link className="btn primary" href="/contracts/new">{t('عقد جديد', 'New contract')}</Link>} />
      <Tabs items={[{ href: '/contracts', label: t('العقود', 'Contracts'), current: tab === 'contracts' }, { href: '/contracts?tab=offices', label: t('مكاتب التأجير', 'Rental offices'), current: tab === 'offices' }]} />
      {tab === 'contracts' ? (
        <section className="card flush">
          {contracts.length === 0 ? <Empty title={t('لا توجد عقود', 'No contracts')} /> : <div className="table-wrap"><table>
            <thead><tr><th>{t('العقد', 'Contract')}</th><th>{t('المكتب', 'Office')}</th><th>{t('السيارات', 'Vehicles')}</th><th>{t('المدة', 'Term')}</th><th>{t('التسعير', 'Pricing')}</th><th>{t('الحالة', 'Status')}</th></tr></thead>
            <tbody>{contracts.map((c) => {
              const left = daysInclusive(today, c.endDate) - 1;
              const st = c.endDate < today ? { tone: 'info', l: t('منتهٍ', 'Ended') } : c.startDate > today ? { tone: 'info', l: t('لم يبدأ', 'Not started') } : left <= c.alertDays ? { tone: 'hot', l: t(`ينتهي خلال ${left} يوم`, `Ends in ${left} d`) } : { tone: 'ok', l: t('ساري', 'Active') };
              return (
                <tr key={c.id}>
                  <td><Link className="rowlink" href={`/contracts/${c.id}`}>{c.number}</Link></td>
                  <td className="small">{c.office.name}</td>
                  <td><span className="row" style={{ gap: 4 }}>{c.vehicles.map((v) => <VCode key={v.id} code={v.vehicle.code} />)}</span></td>
                  <td className="small nowrap">{fmtDay(c.startDate, locale)} – {fmtDay(c.endDate, locale)}</td>
                  <td className="small">{lbl(PRICING, c.pricingBasis, locale)}{!c.pricingConfirmed && <div className="tiny" style={{ color: 'var(--orange-ink)' }}>{t('يحتاج تأكيدًا', 'Needs confirmation')}</div>}</td>
                  <td><Badge tone={st.tone}>{st.l}</Badge></td>
                </tr>);
            })}</tbody></table></div>}
        </section>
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
              <ActionForm action={saveOfficeAction} submit={t('حفظ', 'Save')} resetOnSuccess>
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
