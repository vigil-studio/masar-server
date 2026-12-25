import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { SERVICE } from '@/lib/labels';
import { Head } from '@/components/ui';
import { ContractForm } from '@/components/ContractForm';
import { contractT } from '@/components/contractT';
import { saveContractAction } from '@/app/actions/contracts';

export default async function NewContract() {
  const ctx = await staffCtx();
  if (!ctx.perms.has('contracts.manage')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const offices = await prisma.rentalOffice.findMany({ where: { companyId: cid, archived: false } });
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid, archived: false, ownership: 'RENTED' } })).sort(byCode);
  return (
    <>
      <Head title={t('عقد جديد', 'New contract')} crumbs={[{ href: '/contracts', label: t('العقود', 'Contracts') }]} />
      {offices.length === 0 ? <div className="notice warn">{t('أضف مكتب تأجير أولًا من تبويب مكاتب التأجير.', 'Add a rental office first.')}</div> : (
        <ContractForm action={saveContractAction} T={contractT(t)} offices={offices} vehicles={vehicles.map((v) => ({ id: v.id, label: `${v.code} — ${v.plate}` }))} services={Object.keys(SERVICE).map((k) => ({ key: k, label: SERVICE[k][locale] }))} />
      )}
    </>
  );
}
