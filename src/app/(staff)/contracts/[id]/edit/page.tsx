import { idOf } from '@/lib/paging';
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

export default async function EditContract({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('contracts.manage')) notFound();
  const { t, locale } = await getT();
  const cid = ctx.user.companyId;
  const c = await prisma.contract.findFirst({ where: { id: idOf((await params).id), companyId: cid }, include: { vehicles: true, services: true } });
  if (!c) notFound();
  const offices = await prisma.rentalOffice.findMany({ where: { companyId: cid } });
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: cid, ownership: 'RENTED' } })).sort(byCode);
  return (
    <>
      <Head title={t(`تعديل العقد ${c.number}`, `Edit contract ${c.number}`)} crumbs={[{ href: '/contracts', label: t('العقود', 'Contracts') }, { href: `/contracts/${c.id}`, label: c.number }]} />
      <ContractForm
        action={saveContractAction} T={contractT(t)} offices={offices}
        vehicles={vehicles.map((v) => ({ id: v.id, label: `${v.code} — ${v.plate}` }))}
        services={Object.keys(SERVICE).map((k) => ({ key: k, label: SERVICE[k][locale] }))}
        c={{ ...c, rows: c.vehicles.map((v) => ({ vehicleId: v.vehicleId, rent: (v.rentAmount / 100).toFixed(2), odo: v.startOdometer != null ? String(v.startOdometer) : '' })), services: Object.fromEntries(c.services.map((s) => [s.type, s.terms])) }}
      />
    </>
  );
}
