import { pageCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { ActionForm } from '@/components/ActionForm';
import { changePasswordAction, logoutAction } from '@/app/actions/auth';

export default async function ChangePassword() {
  const ctx = await pageCtx({ allowMustChange: true });
  const { t } = await getT();
  return (
    <main className="auth-form" style={{ minHeight: '100dvh' }}>
      <div className="box card">
        <h1 style={{ fontSize: 22, margin: '0 0 6px' }}>{t('تغيير كلمة المرور', 'Change password')}</h1>
        <p className="muted small">
          {ctx.user.mustChangePassword
            ? t('كلمة المرور الحالية مؤقتة. اختر كلمة مرور جديدة للمتابعة.', 'Your current password is temporary. Choose a new one to continue.')
            : t('8 أحرف على الأقل وتحتوي حرفًا ورقمًا.', 'At least 8 characters with a letter and a number.')}
        </p>
        <ActionForm action={changePasswordAction} submit={t('حفظ ومتابعة', 'Save and continue')} submitClass="btn primary block">
          <div className="stack">
            <label className="field"><span>{t('كلمة المرور الحالية', 'Current password')}</span><input name="current" type="password" autoComplete="current-password" required dir="ltr" /></label>
            <label className="field"><span>{t('كلمة المرور الجديدة', 'New password')}</span><input name="next" type="password" autoComplete="new-password" required minLength={8} dir="ltr" /></label>
            <label className="field"><span>{t('تأكيد كلمة المرور', 'Confirm password')}</span><input name="confirm" type="password" autoComplete="new-password" required minLength={8} dir="ltr" /></label>
          </div>
        </ActionForm>
        <form action={logoutAction} className="mt"><button className="linkbtn small" style={{ color: 'var(--muted)' }}>{t('تسجيل الخروج', 'Sign out')}</button></form>
      </div>
    </main>
  );
}
