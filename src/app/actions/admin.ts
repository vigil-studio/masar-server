'use server';
import { redirect } from 'next/navigation';
import { run, fd, type ActionState } from './_run';
import { createUser, updateUser, setUserActive, resetPassword, saveRole } from '@/server/users';
import { saveSetting, saveStage, saveCategory, markNotifications } from '@/server/admin';
import { syncFuel } from '@/server/fuel';
import { previewImport, commitImport, discardImport, closeRejected } from '@/server/orders';
import { previewSetup, commitSetup, discardSetup, issuePasswords } from '@/server/setup-import';
import { getCtx } from '@/lib/current';
import { DomainError } from '@/lib/errors';
import type { RoleKind } from '@/lib/perms';
import type { SettingKey } from '@/lib/settings';

export async function createUserAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const r = await createUser(ctx, { name: fd.str(f, 'name'), phone: fd.str(f, 'phone'), roleId: fd.id(f, 'roleId'), driverCode: fd.str(f, 'driverCode') || null });
    return { message: t('أُنشئ الحساب. كلمة المرور المؤقتة تظهر مرة واحدة فقط؛ سلّمها للمستخدم مباشرة، وسيُطلب منه تغييرها عند أول دخول.', 'Account created. The temporary password is shown once only; hand it over directly. The user must change it at first sign-in.'), data: { temp: r.tempPassword, phone: r.user.phone } };
  }, '/users');
}
export async function updateUserAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await updateUser(ctx, fd.id(f, 'id'), { name: fd.str(f, 'name'), roleId: fd.id(f, 'roleId'), driverCode: fd.str(f, 'driverCode') || null }); return { message: t('تم الحفظ.', 'Saved.') }; }, '/users');
}
export async function setActiveAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const a = fd.str(f, 'active') === '1'; await setUserActive(ctx, fd.id(f, 'id'), a, fd.str(f, 'reason')); return { message: a ? t('تم التفعيل.', 'Activated.') : t('تم التعطيل وأُنهيت جلساته.', 'Deactivated; sessions ended.') }; }, '/users');
}
export async function resetPasswordAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const temp = await resetPassword(ctx, fd.id(f, 'id'));
    return { message: t('أُعيد التعيين وأُنهيت جلسات المستخدم. كلمة المرور المؤقتة تظهر مرة واحدة فقط.', 'Reset done; user sessions ended. The temporary password is shown once only.'), data: { temp } };
  }, '/users');
}
export async function saveRoleAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    await saveRole(ctx, { id: fd.id(f, 'id') > 0 ? fd.id(f, 'id') : undefined, nameAr: fd.str(f, 'nameAr'), nameEn: fd.str(f, 'nameEn'), kind: fd.str(f, 'kind') as RoleKind, permissions: f.getAll('perm').map(String) });
    return { message: t('حُفظ الدور.', 'Role saved.') };
  }, '/users');
}
export async function saveSettingAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => {
    const key = fd.str(f, 'key') as SettingKey;
    const kind = fd.str(f, 'kind');
    let value: unknown;
    if (kind === 'num') value = fd.int(f, 'value');
    else if (kind === 'pct') { const n = Number(fd.str(f, 'value')); if (!isFinite(n)) throw new DomainError('قيمة غير صحيحة.', 'Invalid value.'); value = Math.round(n * 100); }
    else value = Object.fromEntries(['odometer', 'fuel', 'photos', 'notes', 'history'].map((k) => [k, fd.bool(f, k)]));
    await saveSetting(ctx, key, value);
    return { message: t('تم الحفظ.', 'Saved.') };
  }, '/settings');
}
export async function saveStageAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await saveStage(ctx, { id: fd.id(f, 'id') > 0 ? fd.id(f, 'id') : undefined, nameAr: fd.str(f, 'nameAr'), nameEn: fd.str(f, 'nameEn'), order: fd.int(f, 'order') ?? 0, archived: fd.bool(f, 'archived') }); return { message: t('تم الحفظ.', 'Saved.') }; }, '/settings');
}
export async function saveCategoryAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await saveCategory(ctx, { id: fd.id(f, 'id') > 0 ? fd.id(f, 'id') : undefined, nameAr: fd.str(f, 'nameAr'), nameEn: fd.str(f, 'nameEn'), archived: fd.bool(f, 'archived') }); return { message: t('تم الحفظ.', 'Saved.') }; }, '/settings');
}
export async function markReadAction(f: FormData) {
  const ctx = await getCtx();
  if (!ctx) redirect('/login');
  const id = Number(f.get('id'));
  await markNotifications(ctx, f.get('all') ? 'all' : Number.isInteger(id) && id > 0 ? [id] : []);
  const link = String(f.get('link') ?? '');
  redirect(link.startsWith('/') && !link.startsWith('//') ? link : '/notifications');
}
export async function syncFuelAction(_: ActionState) {
  return run(async (ctx, t) => {
    const r = await syncFuel(ctx);
    // السجل المرفوض والتعارض عمليات مالية لم تدخل أو تنتظر قرارًا، فلا تُخفى خلف «اكتمل»
    return { message: t(`اكتمل الجلب: ${r.added} سجل جديد، ${r.skipped} مكرر تم تجاهله${r.unknown ? `، ${r.unknown} بلا سيارة مربوطة` : ''}${r.conflicts ? `، ${r.conflicts} تعارض محتمل يحسمه المالك` : ''}.${r.invalid ? ` ${r.invalid} سجل غير صالح لم يُحفظ، راجعه في حساب المزوّد.` : ''}`, `Fetch done: ${r.added} new, ${r.skipped} duplicates skipped${r.unknown ? `, ${r.unknown} with no linked vehicle` : ''}${r.conflicts ? `, ${r.conflicts} possible conflicts for the owner to resolve` : ''}.${r.invalid ? ` ${r.invalid} invalid record(s) not saved; check them in the provider account.` : ''}`) };
  }, '/fuel');
}
export async function previewImportAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx) => {
    const file = fd.files(f, 'file')[0];
    if (!file) throw new DomainError('اختر ملف التقرير.', 'Choose the report file.');
    if (file.size > 5 * 1024 * 1024) throw new DomainError('حجم الملف أكبر من 5 ميجابايت.', 'File is larger than 5 MB.');
    id = await previewImport(ctx, { sourceName: fd.str(f, 'sourceName'), periodStart: fd.str(f, 'periodStart'), periodEnd: fd.str(f, 'periodEnd'), fileName: file.name, buf: Buffer.from(await file.arrayBuffer()) });
  }, '/orders');
  if (r?.ok) redirect(`/orders/${id}`);
  return r;
}
export async function commitImportAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await commitImport(ctx, fd.id(f, 'id'), fd.bool(f, 'acceptRejected'), { confirmOtherSource: fd.bool(f, 'confirmOtherSource'), replaceStored: fd.bool(f, 'replaceStored') }); return { message: t('اعتُمد التقرير. الصفوف المرفوضة لم تُستورد.', 'Report committed. Rejected rows were not imported.') }; }, '/orders');
}
export async function closeRejectedAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await closeRejected(ctx, fd.id(f, 'id'), fd.str(f, 'reason')); return { message: t('أُغلقت الصفوف المرفوضة، والسبب محفوظ.', 'Rejected rows closed; the reason is saved.') }; }, '/orders');
}
export async function discardImportAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await discardImport(ctx, fd.id(f, 'id')); return { message: t('أُلغيت المعاينة.', 'Preview discarded.') }; }, '/orders');
}
export async function previewSetupAction(_: ActionState, f: FormData): Promise<ActionState> {
  let id = 0;
  const r = await run(async (ctx, t) => {
    const file = fd.files(f, 'file')[0];
    if (!file) throw new DomainError('اختر الملف.', 'Choose the file.');
    if (file.size > 3 * 1024 * 1024) throw new DomainError('الملف أكبر من 3 ميجابايت.', 'File is larger than 3 MB.');
    id = await previewSetup(ctx, { kind: fd.str(f, 'kind'), fileName: file.name, buf: Buffer.from(await file.arrayBuffer()) });
    return { message: t('المعاينة جاهزة. لم يُحفظ شيء بعد.', 'Preview ready. Nothing has been saved yet.') };
  }, '/import');
  if (r?.ok) redirect(`/import/${id}`);
  return r;
}
export async function commitSetupAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { const n = await commitSetup(ctx, fd.id(f, 'id'), fd.bool(f, 'acceptRejected')); return { message: t(`أُضيف ${n} سجل.`, `${n} record(s) added.`) }; }, ['/import', '/vehicles', '/users', '/custody']);
}
export async function discardSetupAction(_: ActionState, f: FormData) {
  return run(async (ctx, t) => { await discardSetup(ctx, fd.id(f, 'id')); return { message: t('أُلغيت المعاينة.', 'Preview discarded.') }; }, '/import');
}
export async function issuePasswordsAction() {
  return run(async (ctx, t) => { const list = await issuePasswords(ctx); return { message: t(`صدرت ${list.length} كلمة مرور. نزّلها الآن، فلن تظهر مرة أخرى.`, `${list.length} password(s) issued. Download them now; they will not be shown again.`), data: { list } }; }, '/users');
}
