import { cookies } from 'next/headers';
import { Flash } from '@/components/Flash';
import { headers } from 'next/headers';
import { driverCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { LangSwitch } from '@/components/LangSwitch';
import { DriverNav } from '@/components/DriverNav';
import { logoutAction } from '@/app/actions/auth';
import { Mark } from '@/components/brand';
import { LogOut } from 'lucide-react';

export default async function DriverLayout({ children }: { children: React.ReactNode }) {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const path = (await headers()).get('x-pathname') ?? '/driver';
  const company = await prisma.company.findUnique({ where: { id: ctx.user.companyId } });
  const flash = (await cookies()).get('masar_flash')?.value ?? null;
  return (
    <>
    <Flash raw={flash} close={t('إغلاق', 'Close')} />
    <div className="drv">
      <a href="#main" className="skip">{t('تخطَّ إلى المحتوى', 'Skip to content')}</a>
      <header className="drv-top">
        <Mark size={28} />
        <div className="who"><b>{ctx.user.name}</b><small>{t('المندوب', 'Driver')} · <span className="ltr">{ctx.user.driverCode}</span></small></div>
        <span className="spacer" />
        <LangSwitch locale={locale} back={path} className="tb-btn" />
        <form action={logoutAction}><button className="tb-btn icon-only" type="submit" aria-label={t('خروج', 'Sign out')}><LogOut size={17} className="flip" aria-hidden="true" /></button></form>
        {company?.isDemo && <div className="demo-row"><span className="demo-tag"><i aria-hidden="true" />{t('نسخة تجريبية — بيانات مصطنعة', 'Demo — synthetic data')}</span></div>}
      </header>
      <main id="main" className="drv-body">{children}</main>
      <DriverNav items={[{ href: '/driver', label: t('سيارتي', 'My car'), icon: 'car' }, { href: '/driver/issues', label: t('بلاغاتي', 'My issues'), icon: 'issues' }, { href: '/driver/history', label: t('سجلّي', 'History'), icon: 'history' }]} />
    </div>
    </>
  );
}
