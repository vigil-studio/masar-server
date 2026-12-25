import { idOf } from '@/lib/paging';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { Head } from '@/components/ui';
import { VehicleForm } from '@/components/VehicleForm';
import { ActionForm } from '@/components/ActionForm';
import { updateVehicleAction, archiveVehicleAction } from '@/app/actions/vehicles';

export default async function EditVehicle({ params }: { params: Promise<{ id: string }> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('vehicles.manage')) notFound();
  const { t } = await getT();
  const v = await prisma.vehicle.findFirst({ where: { id: idOf((await params).id), companyId: ctx.user.companyId } });
  if (!v) notFound();
  return (
    <>
      <Head title={t(`تعديل السيارة ${v.code}`, `Edit vehicle ${v.code}`)} crumbs={[{ href: '/vehicles', label: t('السيارات', 'Vehicles') }, { href: `/vehicles/${v.id}`, label: v.code }]} />
      <VehicleForm action={updateVehicleAction} v={v} t={t} submit={t('حفظ', 'Save')} />
      <section className="card mt">
        <h2>{v.archived ? t('إعادة السيارة من الأرشيف', 'Restore from archive') : t('أرشفة السيارة', 'Archive vehicle')}</h2>
        <p className="muted small">{t('الأرشفة تخفي السيارة من القوائم وتحفظ كل تاريخها. لا يوجد حذف.', 'Archiving hides the vehicle from lists and keeps its full history. Nothing is deleted.')}</p>
        <ActionForm action={archiveVehicleAction} submit={v.archived ? t('إعادة', 'Restore') : t('أرشفة', 'Archive')} submitClass="btn danger">
          <input type="hidden" name="id" value={v.id} /><input type="hidden" name="archive" value={v.archived ? '0' : '1'} />
          <label className="field"><span>{t('السبب', 'Reason')}</span><input name="reason" required /></label>
        </ActionForm>
      </section>
    </>
  );
}
