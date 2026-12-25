'use server';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { saveContract, saveOffice, archiveContract, SERVICE_TYPES } from '@/server/contracts';
import { inspectFiles } from '@/server/files';
import { parseSar } from '@/lib/money';
import { DomainError } from '@/lib/errors';

export async function saveContractAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx) => {
    const vIds = f.getAll('cv_vehicle').map(Number), rents = f.getAll('cv_rent').map(String), odos = f.getAll('cv_odo').map(String);
    const vehicles = vIds.map((v, i) => {
      const rent = parseSar(rents[i] ?? '');
      if (v > 0 && rent == null) throw new DomainError('مبلغ الإيجار غير صحيح.', 'Invalid rent amount.');
      return { vehicleId: v, rentAmount: rent ?? 0, startOdometer: odos[i]?.trim() ? Number(odos[i].trim().replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/[,٬\s]/g, '')) : null };
    }).filter((x) => x.vehicleId > 0);
    const services = SERVICE_TYPES.filter((s) => fd.bool(f, `svc_${s}`)).map((s) => ({ type: s, terms: fd.str(f, `svc_${s}_terms`) }));
    const km = fd.int(f, 'kmLimit');
    const files = await inspectFiles(fd.files(f, 'files'));
    id = await saveContract(ctx, {
      id: fd.id(f, 'id') > 0 ? fd.id(f, 'id') : undefined, officeId: fd.id(f, 'officeId'), number: fd.str(f, 'number'), startDate: fd.str(f, 'startDate'), endDate: fd.str(f, 'endDate'),
      pricingBasis: fd.str(f, 'pricingBasis'), pricingNote: fd.str(f, 'pricingNote'), kmLimit: km == null || km === 0 ? null : km, kmLimitScope: fd.str(f, 'kmLimitScope') || null,
      alertDays: fd.int(f, 'alertDays'), notes: fd.str(f, 'notes'), vehicles, services,
    }, files);
  }, '/contracts');
  if (r?.ok) redirect(`/contracts/${id}`);
  return r;
}
export async function saveOfficeAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await saveOffice(ctx, { id: fd.id(f, 'id') > 0 ? fd.id(f, 'id') : undefined, name: fd.str(f, 'name'), contact: fd.str(f, 'contact'), phone: fd.str(f, 'phone'), email: fd.str(f, 'email'), notes: fd.str(f, 'notes') });
    return { message: t('تم حفظ المكتب.', 'Office saved.') };
  }, '/contracts');
}
export async function archiveContractAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await archiveContract(ctx, fd.id(f, 'id'), fd.str(f, 'reason'), f.has('archive') ? fd.bool(f, 'archive') : undefined); return { message: t('تم.', 'Done.') }; }, '/contracts');
}
