import { redirect } from 'next/navigation';
import { getCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { ActionForm } from '@/components/ActionForm';
import { LangSwitch } from '@/components/LangSwitch';
import { loginAction } from '@/app/actions/auth';
import { Brand, CarSide } from '@/components/brand';

export default async function LoginPage() {
  if (await getCtx()) redirect('/');
  const { t, locale } = await getT();
  return (
    <main className="auth">
      <section className="auth-art">
        <div className="row between">
          <Brand t={t} />
          <LangSwitch locale={locale} back="/login" className="tb-btn" />
        </div>
        <div className="auth-copy">
          <h1>{t('كم تكلّفك كل سيارة، لكل طلب.', 'What each car costs you, per order.')}</h1>
          <p>{t('العهدة والحالة والمصاريف المعتمدة لأسطول التوصيل، في مكان واحد.', 'Custody, status and approved costs for your delivery fleet, in one place.')}</p>
        </div>
        <div className="box">
          <h2 style={{ fontSize: 14, color: '#8f8c84', fontWeight: 600 }}>{t('تسجيل الدخول', 'Sign in')}</h2>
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
          <p className="tiny mt" style={{ color: '#8f8c84' }}>{t('لا يوجد تسجيل عام. نسيت كلمة المرور؟ اطلب من المسؤول إعادة تعيينها.', 'No public sign-up. Forgot your password? Ask your manager to reset it.')}</p>
        </div>
      </section>
      <section className="auth-form" aria-hidden="true">
        <div className="preview">
          <div className="preview-card">
            <CarSide label="" />
            <div className="eq">
              <div className="eq-term"><b>{t('التكلفة', 'Cost')}</b><span>{t('المعتمدة فقط', 'approved only')}</span></div>
              <span className="eq-op">÷</span>
              <div className="eq-term"><b>{t('الطلبات', 'Orders')}</b><span>{t('المطابقة', 'matched')}</span></div>
              <span className="eq-op">=</span>
              <div className="eq-term result"><b>{t('لكل طلب', 'Per order')}</b><span>{t('قبل أجور المناديب', 'before driver pay')}</span></div>
            </div>
          </div>
          <p className="preview-cap">{t('المالك يرى التكلفة ويعتمد. التشغيل يدير العهد والبلاغات. المندوب يرى سيارته فقط.', 'The owner sees costs and approves. Operations manage custody and issues. Drivers see only their own car.')}</p>
        </div>
      </section>
    </main>
  );
}
