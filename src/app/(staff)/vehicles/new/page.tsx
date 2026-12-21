import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { Head } from '@/components/ui';
import { VehicleForm } from '@/components/VehicleForm';
import { createVehicleAction } from '@/app/actions/vehicles';

export default async function NewVehicle() {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.manage')) notFound();
  const { t } = await getT();
  return (
    <>
      <Head title={t('إضافة سيارة', 'Add vehicle')} crumbs={[{ href: '/vehicles', label: t('السيارات', 'Vehicles') }]} />
      <VehicleForm action={createVehicleAction} t={t} submit={t('إضافة السيارة', 'Add vehicle')} withFiles />
    </>
  );
}
