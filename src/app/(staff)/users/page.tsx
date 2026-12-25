import { notFound } from 'next/navigation';
import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { STAFF_PERMS, DRIVER_PERMS, effectivePerms, parsePerms } from '@/lib/perms';
import { ROLE_KIND, lbl } from '@/lib/labels';
import { Badge, Head, Tabs } from '@/components/ui';
import { ActionForm } from '@/components/ActionForm';
import { Pager } from '@/components/Pager';
import { paging } from '@/lib/paging';
import { createUserAction, updateUserAction, setActiveAction, resetPasswordAction, saveRoleAction } from '@/app/actions/admin';

export default async function Users({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  const ctx = await staffCtx();
  if (!ctx.perms.has('users.view') && !ctx.perms.has('roles.manage')) notFound();
  const { t, locale } = await getT();
  const sp = await searchParams;
  // من يدير الأدوار فقط لا يرى قائمة المستخدمين ولا أرقام جوالاتهم: تبويبه الوحيد «الأدوار»
  const canUsers = ctx.perms.has('users.view'), canRoles = ctx.perms.has('roles.manage');
  const tab = !canUsers || (sp.tab === 'roles' && canRoles) ? 'roles' : 'users';
  const cid = ctx.user.companyId;
  const roles = await prisma.role.findMany({ where: { companyId: cid }, include: { _count: { select: { users: true } } }, orderBy: { id: 'asc' } });
  const q = (sp.q ?? '').trim().slice(0, 60), roleId = Number(sp.role) || undefined;
  const where = { companyId: cid, ...(roleId ? { roleId } : {}), ...(q ? { OR: [{ name: { contains: q } }, { phone: { contains: q } }, { driverCode: { contains: q } }] } : {}) };
  const pg = paging(sp, canUsers ? await prisma.user.count({ where }) : 0, 40);
  const users = canUsers ? await prisma.user.findMany({ where, include: { role: true }, orderBy: [{ active: 'desc' }, { id: 'asc' }], skip: pg.skip, take: pg.take }) : [];
  const manage = ctx.perms.has('users.manage');
  // الأدوار التي يستطيع المنفّذ منحها: المالك يمنح الكل، وغيره لا يمنح المالك ولا دورًا أعلى منه
  const grantable = roles.filter((r) => ctx.kind === 'OWNER' || (r.kind !== 'OWNER' && (r.kind === 'DRIVER' || [...effectivePerms(r.kind, r.permissions)].every((p) => ctx.perms.has(p)))));
  const rname = (r: { nameAr: string; nameEn: string }) => (locale === 'ar' ? r.nameAr : r.nameEn);
  const tempLabel = t('كلمة المرور المؤقتة (لن تظهر مرة أخرى):', 'Temporary password (will not be shown again):');
  return (
    <>
      <Head title={t('المستخدمون والصلاحيات', 'Users & permissions')} sub={t('لا يوجد تسجيل عام. الدخول برقم الجوال وكلمة المرور.', 'No public sign-up. Sign-in is by mobile number and password.')} />
      <Tabs items={[...(canUsers ? [{ href: '/users', label: t('المستخدمون', 'Users'), current: tab === 'users' }] : []), ...(canRoles ? [{ href: '/users?tab=roles', label: t('الأدوار والصلاحيات', 'Roles & permissions'), current: tab === 'roles' }] : [])]} />
      {tab === 'users' ? (
        <div className="grid g-side">
          <section className="card flush">
            <form method="get" className="f-tools" role="search">
              <label className="f-search"><input type="search" name="q" defaultValue={q} placeholder={t('الاسم أو الجوال أو رقم المندوب', 'Name, mobile or driver ID')} aria-label={t('بحث في المستخدمين', 'Search users')} /></label>
              <div className="f-end"><select name="role" defaultValue={roleId ?? ''} aria-label={t('الدور', 'Role')}><option value="">{t('كل الأدوار', 'All roles')}</option>{roles.map((r) => <option key={r.id} value={r.id}>{rname(r)} ({r._count.users})</option>)}</select><button className="btn small">{t('تطبيق', 'Apply')}</button></div>
            </form>
            <div className="table-wrap"><table>
              <thead><tr><th>{t('الاسم', 'Name')}</th><th>{t('الجوال', 'Mobile')}</th><th>{t('الدور', 'Role')}</th><th>{t('الحالة', 'Status')}</th>{manage && <th>{t('إجراءات', 'Actions')}</th>}</tr></thead>
              <tbody>{users.map((u) => {
                const canTouch = manage && (ctx.kind === 'OWNER' || u.role.kind !== 'OWNER');
                return (
                  <tr key={u.id}>
                    <td className="strong">{u.name}{u.driverCode && <div className="tiny muted ltr">{u.driverCode}</div>}{u.id === ctx.user.id && <div className="tiny muted">{t('أنت', 'You')}</div>}</td>
                    <td className="ltr small">{u.phone}</td>
                    <td className="small">{rname(u.role)}</td>
                    <td>{u.active ? <Badge tone="ok">{t('نشط', 'Active')}</Badge> : <Badge tone="info">{t('معطّل', 'Inactive')}</Badge>}{u.mustChangePassword && <div className="tiny muted">{t('بانتظار تغيير كلمة المرور', 'Must change password')}</div>}</td>
                    {manage && <td>{canTouch && u.id !== ctx.user.id ? (
                      <details>
                        <summary className="btn small">{t('إدارة', 'Manage')}</summary>
                        <div className="stack mt-s" style={{ minWidth: 260 }}>
                          <ActionForm action={updateUserAction} submit={t('حفظ', 'Save')} submitClass="btn small">
                            <input type="hidden" name="id" value={u.id} />
                            <div className="stack">
                              <input name="name" defaultValue={u.name} aria-label={t('الاسم', 'Name')} required />
                              <select name="roleId" defaultValue={u.roleId} aria-label={t('الدور', 'Role')}>{grantable.map((r) => <option key={r.id} value={r.id}>{rname(r)}</option>)}</select>
                              <input name="driverCode" defaultValue={u.driverCode ?? ''} placeholder={t('رقم المندوب (للمناديب)', 'Driver ID (drivers)')} aria-label={t('رقم المندوب', 'Driver ID')} dir="ltr" />
                            </div>
                          </ActionForm>
                          <ActionForm action={resetPasswordAction} submit={t('إعادة تعيين كلمة المرور', 'Reset password')} submitClass="btn small" tempLabel={tempLabel} confirm={t('ستُنهى جلسات المستخدم وتُنشأ كلمة مرور مؤقتة. متابعة؟', 'User sessions will end and a temporary password will be created. Continue?')}>
                            <input type="hidden" name="id" value={u.id} />
                          </ActionForm>
                          <ActionForm action={setActiveAction} submit={u.active ? t('تعطيل الحساب', 'Deactivate') : t('تفعيل الحساب', 'Activate')} submitClass={u.active ? 'btn small danger' : 'btn small'}>
                            <input type="hidden" name="id" value={u.id} /><input type="hidden" name="active" value={u.active ? '0' : '1'} />
                            <input name="reason" placeholder={t('السبب', 'Reason')} aria-label={t('السبب', 'Reason')} required />
                          </ActionForm>
                        </div>
                      </details>) : <span className="muted tiny">—</span>}</td>}
                  </tr>);
              })}</tbody>
            </table></div>
            <Pager p={pg} path="/users" sp={sp} t={t} />
          </section>
          {manage && (
            <section className="card">
              <h2>{t('إضافة مستخدم', 'Add user')}</h2>
              <ActionForm action={createUserAction} submit={t('إنشاء الحساب', 'Create account')} resetOnSuccess tempLabel={tempLabel}>
                <div className="stack">
                  <input name="name" placeholder={t('الاسم', 'Name')} aria-label={t('الاسم', 'Name')} required />
                  <input name="phone" placeholder="05XXXXXXXX" aria-label={t('رقم الجوال', 'Mobile number')} inputMode="tel" dir="ltr" required />
                  <select name="roleId" aria-label={t('الدور', 'Role')} required defaultValue="">{[<option key="x" value="" disabled>{t('الدور', 'Role')}</option>, ...grantable.map((r) => <option key={r.id} value={r.id}>{rname(r)}</option>)]}</select>
                  <input name="driverCode" placeholder={t('رقم المندوب (مطلوب للمناديب)', 'Driver ID (required for drivers)')} aria-label={t('رقم المندوب', 'Driver ID')} dir="ltr" />
                  <p className="tiny muted" style={{ margin: 0 }}>{t('رقم المندوب ثابت ويُستخدم لمطابقة تقارير الطلبات.', 'The driver ID is stable and used to match order reports.')}</p>
                </div>
              </ActionForm>
            </section>
          )}
        </div>
      ) : (
        <div className="stack">
          {roles.map((r) => <RoleCard key={r.id} r={r} />)}
          <RoleCard />
        </div>
      )}
    </>
  );

  function RoleCard({ r }: { r?: (typeof roles)[number] }) {
    const kind = r?.kind ?? 'STAFF';
    const own = r ? parsePerms(r.permissions) : [];
    const editable = ctx.perms.has('roles.manage') && kind !== 'OWNER' && (!r || r.id !== ctx.user.roleId);
    const list = kind === 'DRIVER' ? DRIVER_PERMS : STAFF_PERMS;
    if (!r && !ctx.perms.has('roles.manage')) return null;
    return (
      <section className="card">
        <div className="row between">
          <h2 style={{ margin: 0 }}>{r ? rname(r) : t('دور جديد', 'New role')} {r && <Badge tone="info">{lbl(ROLE_KIND, r.kind, locale)}</Badge>}</h2>
          {r && <span className="muted small">{r._count.users} {t('مستخدم', 'users')}</span>}
        </div>
        {kind === 'OWNER' ? (
          <p className="small muted">{t('المالك يملك كل الصلاحيات، وهو وحده من يعتمد المصاريف والتقديرات والتسويات. هذا الدور ثابت.', 'The owner has every permission and is the only one who approves expenses, estimates and settlements. This role is fixed.')}</p>
        ) : !editable ? (
          <p className="small muted">{r && r.id === ctx.user.roleId ? t('لا يمكنك تعديل دورك.', 'You cannot edit your own role.') : t('عرض فقط.', 'View only.')} {own.length} {t('صلاحية', 'permissions')}</p>
        ) : (
          <ActionForm action={saveRoleAction} submit={t('حفظ الدور', 'Save role')} submitClass="btn small primary">
            {r && <input type="hidden" name="id" value={r.id} />}
            <div className="row mt-s">
              <input name="nameAr" defaultValue={r?.nameAr} placeholder={t('الاسم بالعربية', 'Arabic name')} aria-label={t('الاسم بالعربية', 'Arabic name')} required style={{ flex: 1, minWidth: 140 }} />
              <input name="nameEn" defaultValue={r?.nameEn} placeholder={t('الاسم بالإنجليزية', 'English name')} aria-label={t('الاسم بالإنجليزية', 'English name')} required dir="ltr" style={{ flex: 1, minWidth: 140 }} />
              {r ? <input type="hidden" name="kind" value={r.kind} /> : (
                <select name="kind" aria-label={t('النوع', 'Type')} style={{ width: 150 }}><option value="STAFF">{lbl(ROLE_KIND, 'STAFF', locale)}</option><option value="DRIVER">{lbl(ROLE_KIND, 'DRIVER', locale)}</option></select>
              )}
            </div>
            <div className="perm-grid mt-s">
              {(r ? list : [...STAFF_PERMS, ...DRIVER_PERMS]).map(([k, ar, en]) => {
                const mine = ctx.kind === 'OWNER' || ctx.perms.has(k) || k.startsWith('driver.');
                return (
                  <label key={k} className="check small" title={!mine ? t('لا تملك هذه الصلاحية فلا يمكنك منحها', 'You do not hold this permission') : undefined}>
                    <input type="checkbox" name="perm" value={k} defaultChecked={own.includes(k)} disabled={!mine} /> {locale === 'ar' ? ar : en}
                  </label>
                );
              })}
            </div>
            <p className="tiny muted">{t('اعتماد المصاريف والتقديرات والتسويات ليس صلاحية قابلة للمنح: هو للمالك فقط. الخادم يرفض منح صلاحية لا تملكها.', 'Approving expenses, estimates and settlements is not grantable: it is owner-only. The server rejects granting permissions you do not hold.')}</p>
          </ActionForm>
        )}
      </section>
    );
  }
}
