import { redirect } from 'next/navigation';
import { getCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { ActionForm } from '@/components/ActionForm';
import { LangSwitch } from '@/components/LangSwitch';
import { loginAction } from '@/app/actions/auth';
import { Brand } from '@/components/brand';
import { DemoAccounts } from '@/components/DemoAccounts';
import { DEMO_ACCOUNTS, isOnlineDemo } from '@/lib/online';
import Link from 'next/link';

export default async function LoginPage({ searchParams }: { searchParams: Promise<Record<string, string>> }) {
  if (await getCtx()) redirect('/');
  const { t, locale } = await getT();
  const demo = isOnlineDemo();
  const pick = demo && (await searchParams).other !== '1';
  return (
    <main className="login">
      <section className="login-main">
        <div className="login-top"><Brand t={t} /><LangSwitch locale={locale} back="/login" className="tb-btn row" /></div>
        <div className="login-copy">
          <h1>{t('كم تكلّفك كل سيارة، لكل طلب.', 'What each car costs you, per order.')}</h1>
          <p>{t('العهدة والحالة والمصاريف المعتمدة لأسطول التوصيل، في مكان واحد.', 'Custody, status and approved costs for your delivery fleet, in one place.')}</p>
        </div>
        <div className="choose">
          <h2>{t('تسجيل الدخول', 'Sign in')}</h2>
          <ActionForm action={loginAction} submit={t('دخول', 'Sign in')} pending={t('جارٍ التحقق…', 'Checking…')} submitClass="btn primary block">
            {pick ? <DemoAccounts label={t('ادخل بصفة', 'Sign in as')} items={DEMO_ACCOUNTS.map((a) => ({ phone: a.phone, name: t(a.ar, a.en), sub: t(a.arSub, a.enSub) }))} /> : <label className="field"><span>{t('رقم الجوال', 'Mobile number')}</span><input name="phone" inputMode="tel" autoComplete="username" placeholder="05XXXXXXXX" required dir="ltr" /></label>}
            <label className="field"><span>{t('كلمة المرور', 'Password')}</span><input name="password" type="password" inputMode={pick ? 'numeric' : undefined} autoComplete="current-password" required dir="ltr" /></label>
          </ActionForm>
          {demo && <p className="notice" data-testid="online-note">{t('نسخة عرض ببيانات مصطنعة. تُمسح التعديلات تلقائيًا، فلا تُدخل بيانات حقيقية.', 'Demo with synthetic data. Changes are cleared automatically, so do not enter real data.')}</p>}
          {demo ? <p className="small muted"><Link className="link" href={pick ? '/login?other=1' : '/login'}>{pick ? t('الدخول برقم جوال آخر', 'Use another mobile number') : t('اختيار حساب العرض', 'Choose a demo account')}</Link></p>
            : <p className="small muted">{t('لا يوجد تسجيل عام. نسيت كلمة المرور؟ اطلب من المسؤول إعادة تعيينها.', 'No public sign-up. Forgot your password? Ask your manager to reset it.')}</p>}
        </div>
      </section>
      <section className="login-art">
        <div className="preview mini">
          <div className="panel-x">
            <div className="px-h"><strong>{t('كيف تُحسب التكلفة', 'How the cost is calculated')}</strong></div>
            <ul className="how">
              <li><b>{t('التكلفة', 'Cost')}</b><span>{t('المصاريف المعتمدة فقط، بعد خصم التسويات', 'Approved expenses only, less settlements')}</span></li>
              <li><b>{t('الطلبات', 'Orders')}</b><span>{t('المطابقة للسيارة حسب العهدة ووقت الطلب', 'Matched to the car by custody and order time')}</span></li>
              <li><b>{t('لكل طلب', 'Per order')}</b><span>{t('التكلفة على الطلبات، قبل أجور المناديب', 'Cost divided by orders, before driver pay')}</span></li>
            </ul>
          </div>
          <div className="panel-x">
            <div className="px-h"><strong>{t('من يرى ماذا', 'Who sees what')}</strong></div>
            <ul className="how">
              <li><b>{t('المالك', 'Owner')}</b><span>{t('يرى التكلفة ويعتمد المصاريف', 'Sees costs and approves expenses')}</span></li>
              <li><b>{t('التشغيل', 'Operations')}</b><span>{t('يدير العهد والبلاغات', 'Manages custody and issues')}</span></li>
              <li><b>{t('المندوب', 'Driver')}</b><span>{t('يرى سيارته فقط', 'Sees only their own car')}</span></li>
            </ul>
          </div>
        </div>
      </section>
    </main>
  );
}
