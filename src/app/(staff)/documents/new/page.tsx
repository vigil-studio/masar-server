import { flat } from '@/lib/paging';
import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { byCode } from '@/lib/sort';
import { DOC_TYPE } from '@/lib/labels';
import { Head } from '@/components/ui';
import { DocumentForm } from '@/components/documents';

export default async function NewDocument({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('documents.manage')) notFound();
  const { t, locale } = await getT();
  const sp = flat(await searchParams);
  const vehicles = (await prisma.vehicle.findMany({ where: { companyId: ctx.user.companyId, archived: false }, select: { id: true, code: true, plate: true } })).sort(byCode);
  const vehicleId = vehicles.some((v) => v.id === Number(sp.vehicle)) ? Number(sp.vehicle) : undefined, type = sp.type in DOC_TYPE ? sp.type : undefined;
  const cur = vehicleId && type ? await prisma.vehicleDocument.findFirst({ where: { vehicleId, type, isCurrent: true } }) : null;
  return (
    <>
      <Head title={cur ? t('رفع نسخة جديدة', 'Upload new version') : t('رفع وثيقة', 'Upload document')} crumbs={[{ href: '/documents', label: t('الوثائق', 'Documents') }]} sub={t('إذا وُجدت نسخة سابقة من النوع نفسه، تُحفظ في سجل السيارة.', 'If an earlier version of the same type exists, it is kept in the vehicle history.')} />
      <section className="card"><DocumentForm t={t} locale={locale} vehicles={vehicles} vehicleId={vehicleId} type={type} back="vehicle" replacing={!!cur} /></section>
    </>
  );
}
