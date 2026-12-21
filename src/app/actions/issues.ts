'use server';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { createIssue, changeStage, assignIssue, updateIssueDetails, addIssueNote, addEstimate, decideEstimate } from '@/server/issues';
import { inspectFiles, storeFiles } from '@/server/files';
import { parseSar } from '@/lib/money';
import { DomainError } from '@/lib/errors';

const money = (f: FormData, k: string) => {
  const v = parseSar(fd.str(f, k));
  if (v == null) throw new DomainError('المبلغ غير صحيح. مثال: 1250.50', 'Invalid amount. Example: 1250.50');
  return v;
};

export async function createIssueAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0, driver = false;
  const r = await run(async (ctx) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const i = await createIssue(ctx, { vehicleId: fd.id(f, 'vehicleId'), type: fd.str(f, 'type'), description: fd.str(f, 'description'), unusable: fd.bool(f, 'unusable') });
    await storeFiles(ctx, 'issue', i.id, files);
    id = i.id; driver = ctx.kind === 'DRIVER';
  }, '/');
  if (r?.ok) redirect(driver ? `/driver/issues/${id}?new=1` : `/issues/${id}`);
  return r;
}
export async function stageAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await changeStage(ctx, fd.id(f, 'id'), fd.id(f, 'stageId'), fd.str(f, 'note')); return { message: t('تم تحديث المرحلة.', 'Stage updated.') }; }, '/');
}
export async function assignIssueAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const a = fd.id(f, 'assigneeId'); await assignIssue(ctx, fd.id(f, 'id'), a > 0 ? a : null); return { message: t('تم الإسناد.', 'Assigned.') }; }, '/');
}
export async function issueDetailsAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await updateIssueDetails(ctx, fd.id(f, 'id'), { coverage: fd.str(f, 'coverage'), repairParty: fd.str(f, 'repairParty'), expectedAt: fd.str(f, 'expectedAt'), note: fd.str(f, 'note') }); return { message: t('تم الحفظ.', 'Saved.') }; }, '/');
}
export async function issueNoteAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'photos'));
    const id = fd.id(f, 'id');
    await addIssueNote(ctx, id, fd.str(f, 'note') || (files.length ? 'مرفقات' : ''));
    await storeFiles(ctx, 'issue', id, files);
    return { message: t('تمت الإضافة.', 'Added.') };
  }, '/');
}
export async function estimateAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await addEstimate(ctx, fd.id(f, 'id'), money(f, 'amount'), fd.str(f, 'note')); return { message: t('أُرسل التقدير للمالك.', 'Estimate sent to the owner.') }; }, '/');
}
export async function decideEstimateAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const ok = fd.str(f, 'decision') === 'approve'; await decideEstimate(ctx, fd.id(f, 'estimateId'), ok, fd.str(f, 'reason')); return { message: ok ? t('تمت الموافقة على التقدير.', 'Estimate approved.') : t('تم رفض التقدير.', 'Estimate rejected.') }; }, '/');
}
