import { redirect } from 'next/navigation';
import { getCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { ActionForm } from '@/components/ActionForm';
import { LangSwitch } from '@/components/LangSwitch';
import { loginAction } from '@/app/actions/auth';

export default async function LoginPage() {
  if (await getCtx()) redirect('/');
  const { t, locale } = await getT();
  return (
    <main className="auth">
      <section className="auth-art">
        <div className="row between">
          <div className="brand" style={{ padding: 0 }}>
            <i /> <b>{t('مسار', 'MASAR')}</b> <span>MASAR by VIGIL</span>
          </div>
          <LangSwitch locale={locale} back="/login" className="btn small dark" />
        </div>
        <div>
          <h1>{t('اعرف حالة كل سيارة', 'Know the status of every vehicle')}<br /><em>{t('وكم تكلّفك', 'and what it costs you')}</em>{t('، من لوحة واحدة.', ', from one board.')}</h1>
          <p>{t('منصة مراقبة سيارات التوصيل وتكاليفها: العهدة، والحالة، والبلاغات، والمصاريف المعتمدة لكل سيارة.', 'Delivery fleet monitoring and costs: custody, status, issues and approved expenses for every vehicle.')}</p>
        </div>
        <p className="tiny">{t('بيئة تجريبية محلية. لا يوجد تسجيل عام؛ الحسابات يُنشئها المالك أو مسؤول مخوّل.', 'Local demo environment. No public sign-up; accounts are created by the owner or an authorised manager.')}</p>
        <svg className="lines" viewBox="0 0 400 400" aria-hidden="true">
          <path d="M0 340 C 120 340, 120 220, 220 220 S 330 90, 400 90" fill="none" stroke="#FF4A1C" strokeWidth="3" />
          <path d="M0 380 C 140 380, 160 280, 260 280 S 360 170, 400 170" fill="none" stroke="#3a3a42" strokeWidth="2" />
          <circle cx="220" cy="220" r="7" fill="#FF4A1C" />
        </svg>
      </section>
      <section className="auth-form">
        <div className="box">
          <h2 style={{ fontSize: 22 }}>{t('تسجيل الدخول', 'Sign in')}</h2>
          <p className="muted small">{t('برقم الجوال وكلمة المرور.', 'With your mobile number and password.')}</p>
          <ActionForm action={loginAction} submit={t('دخول', 'Sign in')} pending={t('جارٍ التحقق…', 'Checking…')} submitClass="btn primary block">
            <div className="stack">
              <label className="field">
                <span>{t('رقم الجوال', 'Mobile number')}</span>
                <input name="phone" inputMode="tel" autoComplete="username" placeholder="05XXXXXXXX" required dir="ltr" />
              </label>
              <label className="field">
                <span>{t('كلمة المرور', 'Password')}</span>
                <input name="password" type="password" autoComplete="current-password" required dir="ltr" />
              </label>
            </div>
          </ActionForm>
          <p className="tiny muted mt">{t('نسيت كلمة المرور؟ اطلب من المسؤول إعادة تعيينها.', 'Forgot your password? Ask your manager to reset it.')}</p>
        </div>
      </section>
    </main>
  );
}
