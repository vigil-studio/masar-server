import { cookies } from 'next/headers';
import { Flash } from '@/components/Flash';
import { headers } from 'next/headers';
import { driverCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { LangSwitch } from '@/components/LangSwitch';
import { DriverNav } from '@/components/DriverNav';
import { logoutAction } from '@/app/actions/auth';
import { Menus } from '@/components/Menus';
import { initials } from '@/lib/text';
import { Brand } from '@/components/brand';
import { ChevronDown, LogOut } from 'lucide-react';

export default async function DriverLayout({ children }: { children: React.ReactNode }) {
  const ctx = await driverCtx();
  const { t, locale } = await getT();
  const path = (await headers()).get('x-pathname') ?? '/driver';
  const company = await prisma.company.findUnique({ where: { id: ctx.user.companyId } });
  const flash = (await cookies()).get('masar_flash')?.value ?? null;
  return (
    <>
    <Flash raw={flash} close={t('إغلاق', 'Close')} />
    <div className="app driver drv">
      <Menus />
      <a href="#main" className="skip">{t('تخطَّ إلى المحتوى', 'Skip to content')}</a>
      <header className="top">
        <Brand t={t} />
        <div className="top-tools">
          {company?.isDemo && <span className="demo-tag"><i aria-hidden="true" />{t('بيانات مصطنعة', 'Synthetic data')}</span>}
          <details className="acct">
            <summary aria-label={t('الحساب', 'Account')}><span className="avatar" aria-hidden="true">{initials(ctx.user.name)}</span><ChevronDown size={14} aria-hidden="true" /></summary>
            <div className="menu">
              <span className="who"><b>{ctx.user.name}</b><small>{t('المندوب', 'Driver')} · <span className="ltr">{ctx.user.driverCode}</span></small></span>
              <LangSwitch locale={locale} back={path} className="menu-row" />
              <form action={logoutAction}><button className="menu-row" type="submit"><LogOut size={17} strokeWidth={1.75} className="flip" aria-hidden="true" />{t('خروج', 'Sign out')}</button></form>
            </div>
          </details>
        </div>
      </header>
      <main id="main" className="page">{children}</main>
      <DriverNav label={t('الأقسام', 'Sections')} items={[{ href: '/driver', label: t('سيارتي', 'My car'), icon: 'car' }, { href: '/driver/issues', label: t('بلاغاتي', 'My issues'), icon: 'issues' }, ...(ctx.perms.has('driver.accidents') ? [{ href: '/driver/accidents', label: t('حوادثي', 'Accidents'), icon: 'accidents' as const }] : []), { href: '/driver/history', label: t('سجلّي', 'History'), icon: 'history' }]} />
    </div>
    </>
  );
}
