'use server';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { createExpense, decideExpense, returnForReview, correctExpense, createSettlement, decideSettlement } from '@/server/expenses';
import { prepareRent } from '@/server/contracts';
import { inspectFiles, storeFiles } from '@/server/files';
import { parseSar, type VatMode } from '@/lib/money';
import { DomainError } from '@/lib/errors';
import { requireOwner } from '@/lib/auth';

const money = (s: string) => {
  const v = parseSar(s);
  if (v == null) throw new DomainError('المبلغ غير صحيح. مثال: 1250.50', 'Invalid amount. Example: 1250.50');
  return v;
};
const rateBp = (f: FormData) => {
  const s = fd.str(f, 'vatRate') || '15';
  const n = Number(s.replace('٫', '.'));
  if (!isFinite(n) || n < 0 || n > 50) throw new DomainError('نسبة الضريبة غير صحيحة.', 'Invalid VAT rate.');
  return Math.round(n * 100);
};
function allocations(f: FormData) {
  if (fd.str(f, 'mode') !== 'shared') return undefined;
  const vs = f.getAll('alloc_vehicle').map(Number), as = f.getAll('alloc_amount').map(String);
  return vs.map((v, i) => ({ vehicleId: v, total: money(as[i] ?? '') })).filter((a) => a.vehicleId > 0);
}

export async function createExpenseAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx) => {
    const files = await inspectFiles(fd.files(f, 'doc'));
    const e = await createExpense(ctx, {
      vehicleId: fd.str(f, 'mode') === 'shared' ? null : fd.id(f, 'vehicleId'), allocations: allocations(f), categoryId: fd.id(f, 'categoryId'), description: fd.str(f, 'description'),
      docDate: fd.str(f, 'docDate'), serviceStart: fd.str(f, 'serviceStart'), serviceEnd: fd.str(f, 'serviceEnd') || fd.str(f, 'serviceStart'),
      vatMode: fd.str(f, 'vatMode') as VatMode, vatRateBp: rateBp(f), amount: money(fd.str(f, 'amount')), issueId: fd.id(f, 'issueId') > 0 ? fd.id(f, 'issueId') : null, accidentId: fd.id(f, 'accidentId') > 0 ? fd.id(f, 'accidentId') : null,
      docException: fd.str(f, 'docException'), hasDocument: files.length > 0,
    });
    await storeFiles(ctx, 'expense', e.id, files);
    id = e.id;
  }, '/');
  if (r?.ok) redirect(`/expenses/${id}?created=1`);
  return r;
}
export async function decideExpenseAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const ok = fd.str(f, 'decision') === 'approve';
    await decideExpense(ctx, fd.id(f, 'id'), ok, fd.str(f, 'note'), fd.bool(f, 'overrun'));
    return { message: ok ? t('تم الاعتماد.', 'Approved.') : t('تم الرفض.', 'Rejected.') };
  }, '/');
}
export async function bulkApproveAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    requireOwner(ctx);
    const ids = f.getAll('ids').map(Number).filter((n) => n > 0);
    if (!ids.length) throw new DomainError('اختر عناصر للاعتماد.', 'Select items to approve.');
    let n = 0;
    for (const id of ids) { await decideExpense(ctx, id, true, 'اعتماد جماعي'); n++; }
    return { message: t(`تم اعتماد ${n} عنصر.`, `${n} item(s) approved.`) };
  }, '/');
}
export async function returnExpenseAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await returnForReview(ctx, fd.id(f, 'id'), fd.str(f, 'reason')); return { message: t('أُعيد المصروف للمراجعة ولم يعد محسوبًا حتى يُعتمد تصحيحه.', 'Returned for review; not counted until the correction is approved.') }; }, '/');
}
export async function correctExpenseAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await correctExpense(ctx, fd.id(f, 'id'), {
      vehicleId: fd.str(f, 'mode') === 'shared' ? null : fd.id(f, 'vehicleId'), allocations: allocations(f), description: fd.str(f, 'description'),
      docDate: fd.str(f, 'docDate'), serviceStart: fd.str(f, 'serviceStart'), serviceEnd: fd.str(f, 'serviceEnd') || fd.str(f, 'serviceStart'),
      vatMode: fd.str(f, 'vatMode') as VatMode, vatRateBp: rateBp(f), amount: money(fd.str(f, 'amount')), docException: fd.str(f, 'docException'), reason: fd.str(f, 'reason'),
    });
    return { message: t('حُفظ التصحيح وأُرسل للاعتماد. القيمة السابقة محفوظة في السجل.', 'Correction saved and sent for approval. The previous value is kept.') };
  }, '/');
}
export async function createSettlementAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const files = await inspectFiles(fd.files(f, 'doc'));
    const s = await createSettlement(ctx, { vehicleId: fd.id(f, 'vehicleId'), kind: fd.str(f, 'kind'), source: fd.str(f, 'source'), reason: fd.str(f, 'reason'), serviceStart: fd.str(f, 'serviceStart'), serviceEnd: fd.str(f, 'serviceEnd') || fd.str(f, 'serviceStart'), amount: money(fd.str(f, 'amount')) });
    await storeFiles(ctx, 'settlement', s.id, files);
    return { message: t('سُجّلت التسوية بانتظار اعتماد المالك.', 'Settlement recorded, awaiting owner approval.') };
  }, '/');
}
export async function decideSettlementAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const ok = fd.str(f, 'decision') === 'approve'; await decideSettlement(ctx, fd.id(f, 'id'), ok, fd.str(f, 'note')); return { message: ok ? t('تم الاعتماد.', 'Approved.') : t('تم الرفض.', 'Rejected.') }; }, '/');
}
export async function prepareRentAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await prepareRent(ctx, { contractId: fd.id(f, 'contractId'), vehicleId: fd.id(f, 'vehicleId'), serviceStart: fd.str(f, 'serviceStart'), serviceEnd: fd.str(f, 'serviceEnd'), amount: money(fd.str(f, 'amount')), docDate: fd.str(f, 'docDate') || fd.str(f, 'serviceEnd'), note: fd.str(f, 'note') });
    return { message: t('أُعدّ سجل الإيجار بانتظار اعتماد المالك. لا يُحسب قبل الاعتماد.', 'Rent record prepared, awaiting owner approval. Not counted before approval.') };
  }, '/');
}
