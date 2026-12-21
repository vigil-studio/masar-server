import { cookies } from 'next/headers';
import { Flash } from '@/components/Flash';
import { headers } from 'next/headers';
import { driverCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { LangSwitch } from '@/components/LangSwitch';
import { DriverNav } from '@/components/DriverNav';
import { logoutAction } from '@/app/actions/auth';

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
        <span className="brand-dot" aria-hidden="true" />
        <div style={{ minWidth: 0 }}>
          <b>{t('مسار', 'MASAR')}</b>
          <div className="tiny" style={{ color: '#a8a294', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>{ctx.user.name} · <span className="ltr">{ctx.user.driverCode}</span></div>
        </div>
        <span className="spacer" />
        <LangSwitch locale={locale} back={path} className="btn small dark" />
        <form action={logoutAction}><button className="btn small dark" type="submit">{t('خروج', 'Sign out')}</button></form>
      </header>
      <div className="demo-strip">{t('مساحة تجريبية', 'Demo workspace')} · {company?.name}</div>
      <main id="main" className="drv-body">{children}</main>
      <DriverNav items={[{ href: '/driver', label: t('سيارتي', 'My car') }, { href: '/driver/issues', label: t('بلاغاتي', 'My issues') }, { href: '/driver/history', label: t('سجلّي', 'History') }]} />
    </div>
    </>
  );
}
