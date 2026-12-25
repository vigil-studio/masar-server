'use server';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { addAccidentFiles, addAccidentNote, assignAccident, changeAccidentStatus, createAccident, createRepairIssue, updateAccident } from '@/server/accidents';
import { uploadDocument } from '@/server/documents';
import { inspectFiles } from '@/server/files';
import { mapVehicle, resolveConflict, runSync, setIntegrationEnabled, unmapVehicle } from '@/server/integrations/runner';
import { CREDENTIAL_FIELDS, clearCredentials, saveCredentials } from '@/server/integrations/credentials';
import { SYNC_ERROR } from '@/lib/labels';
import { DomainError } from '@/lib/errors';
import { riyadhLocalToDate } from '@/lib/time';

// ---------------- الحوادث ----------------
export async function createAccidentAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0, driver = false;
  const r = await run(async (ctx) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const vehicleId = fd.id(f, 'vehicleId'), issueId = fd.id(f, 'issueId');
    const a = await createAccident(ctx, {
      vehicleId: vehicleId > 0 ? vehicleId : null, occurredAt: riyadhLocalToDate(fd.str(f, 'occurredAt')), place: fd.str(f, 'place'), description: fd.str(f, 'description'), unusable: fd.bool(f, 'unusable'),
      externalRef: fd.str(f, 'externalRef'), externalBy: fd.str(f, 'externalBy'), clientKey: fd.str(f, 'clientKey') || null, issueId: issueId > 0 ? issueId : null,
    }, files);
    id = a.id; driver = ctx.kind === 'DRIVER';
  }, '/');
  if (r?.ok) redirect(driver ? `/driver/accidents/${id}?new=1` : `/accidents/${id}`);
  return r;
}
export async function accidentStatusAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await changeAccidentStatus(ctx, fd.id(f, 'id'), fd.str(f, 'status'), fd.str(f, 'note')); return { message: t('تم تحديث حالة الحادث.', 'Accident status updated.') }; });
}
export async function assignAccidentAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const a = fd.id(f, 'assigneeId'); await assignAccident(ctx, fd.id(f, 'id'), a > 0 ? a : null); return { message: t('تم الإسناد.', 'Assigned.') }; });
}
export async function updateAccidentAction(_: ActionState, f: FormData) {
  return run(async (ctx) => { await updateAccident(ctx, fd.id(f, 'id'), { occurredAt: riyadhLocalToDate(fd.str(f, 'occurredAt')), place: fd.str(f, 'place'), description: fd.str(f, 'description'), externalRef: fd.str(f, 'externalRef'), externalBy: fd.str(f, 'externalBy') }); });
}
export async function accidentNoteAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const id = fd.id(f, 'id'), files = await inspectFiles(fd.files(f, 'photos')), note = fd.str(f, 'note');
    if (note || !files.length) await addAccidentNote(ctx, id, note);
    await addAccidentFiles(ctx, id, files);
    return { message: t('تمت الإضافة.', 'Added.') };
  });
}
export async function repairIssueAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx, t) => { id = (await createRepairIssue(ctx, fd.id(f, 'id'), { type: fd.str(f, 'type'), description: fd.str(f, 'description') })).id; return { message: t('أُنشئ بلاغ الإصلاح وارتبط بالحادث.', 'Repair issue created and linked to the accident.') }; });
  if (r?.ok) redirect(`/issues/${id}`);
  return r;
}

// ---------------- الوثائق ----------------
export async function uploadDocumentAction(_: ActionState, f: FormData): Promise<ActionState> {
  let to = '';
  const r = await run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'files'), { documents: true });
    const d = await uploadDocument(ctx, {
      vehicleId: fd.id(f, 'vehicleId'), type: fd.str(f, 'type'), number: fd.str(f, 'number'), issuer: fd.str(f, 'issuer'), notes: fd.str(f, 'notes'),
      issueDate: fd.str(f, 'issueDate'), issueCalendar: fd.str(f, 'issueCalendar'), expiryDate: fd.str(f, 'expiryDate'), expiryCalendar: fd.str(f, 'expiryCalendar'),
    }, files);
    if (fd.str(f, 'back') === 'vehicle') to = `/vehicles/${d.vehicleId}?tab=documents`;
    return { message: d.version > 1 ? t(`رُفعت النسخة ${d.version}، والسابقة محفوظة في السجل.`, `Version ${d.version} uploaded; the previous one is kept in the history.`) : t('رُفعت الوثيقة.', 'Document uploaded.') };
  });
  if (r?.ok && to) redirect(to);
  return r;
}

// ---------------- الربط ----------------
export async function toggleIntegrationAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const on = fd.str(f, 'on') === '1'; await setIntegrationEnabled(ctx, fd.str(f, 'provider'), on); return { message: on ? t('شُغّلت المزامنة.', 'Sync enabled.') : t('أُوقفت المزامنة. البيانات السابقة باقية.', 'Sync stopped. Existing data stays.') }; });
}
export async function saveCredentialsAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const provider = fd.str(f, 'provider'), keys = new Set(Object.values(CREDENTIAL_FIELDS).flat().map((x) => x.key));
    const { changed } = await saveCredentials(ctx, provider, Object.fromEntries([...keys].map((k) => [k, fd.str(f, k)])));
    return { message: changed.length ? t('حُفظت المفاتيح مشفّرة.', 'Keys saved, encrypted.') : t('المفاتيح نفسها محفوظة من قبل. يمكنك إعادة المحاولة الآن.', 'These keys were already saved. You can try again now.') };
  });
}
export async function clearCredentialsAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await clearCredentials(ctx, fd.str(f, 'provider')); return { message: t('أُزيلت المفاتيح وأُوقفت المزامنة.', 'Keys removed and sync stopped.') }; });
}
export async function syncIntegrationAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const r = await runSync(ctx, fd.str(f, 'provider'));
    if (r.result === 'FAILED') {
      const e = SYNC_ERROR[r.errorCode ?? 'INTERNAL'] ?? SYNC_ERROR.INTERNAL;
      // الأيام التي اكتملت قبل الخطأ محفوظة، والمزامنة التالية تكمل بعدها
      const kept = r.added ? [` ما وصل قبل الخطأ محفوظ: ${r.added} عملية جديدة.`, ` What arrived before the error is saved: ${r.added} new.`] : ['', ''];
      throw new DomainError(e.ar + kept[0], e.en + kept[1], r.errorCode ?? 'FAILED');
    }
    // السجل المرفوض عملية مالية لم تدخل، فلا نخفيها
    const bad = r.invalid ? [` ${r.invalid} سجل غير صالح لم يُحفظ، راجعه في حساب المزوّد.`, ` ${r.invalid} invalid record(s) not saved; check them in the provider account.`] : ['', ''];
    return { message: t(`اكتملت المزامنة: ${r.added} جديد، ${r.duplicates} مكرر تم تجاهله، ${r.unmatched} بلا سيارة مربوطة، ${r.conflicts} تعارض محتمل.${bad[0]}`, `Sync done: ${r.added} new, ${r.duplicates} duplicates skipped, ${r.unmatched} unmatched, ${r.conflicts} possible conflicts.${bad[1]}`) };
  });
}
export async function mapVehicleAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const r = await mapVehicle(ctx, fd.str(f, 'provider'), fd.id(f, 'vehicleId'), fd.str(f, 'externalId')); return { message: r.attached ? t(`تم الربط، وتحولت ${r.attached} عملية سابقة لمصاريف بانتظار الاعتماد.`, `Mapped; ${r.attached} earlier transactions became expenses awaiting approval.`) : t('تم الربط.', 'Mapped.') }; });
}
export async function unmapVehicleAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await unmapVehicle(ctx, fd.id(f, 'id')); return { message: t('أُلغي الربط للعمليات القادمة.', 'Unmapped for future transactions.') }; });
}
export async function resolveConflictAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const d = fd.str(f, 'decision'), keep = /^SAME:(\d+)$/.exec(d);
    await resolveConflict(ctx, fd.id(f, 'id'), keep ? 'SAME' : d, keep ? Number(keep[1]) : undefined, fd.str(f, 'note'));
    return { message: t('حُسم التعارض، ولم يُحذف أي سجل.', 'Conflict resolved; no record was deleted.') };
  });
}
