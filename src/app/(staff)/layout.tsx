import { cookies } from 'next/headers';
import { Flash } from '@/components/Flash';
import Link from 'next/link';
import { headers } from 'next/headers';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { Shell, type NavItem } from '@/components/Nav';
import { LangSwitch } from '@/components/LangSwitch';
import { logoutAction } from '@/app/actions/auth';
import { Brand } from '@/components/brand';
import { Bell, KeyRound, LogOut, Search } from 'lucide-react';

export default async function StaffLayout({ children }: { children: React.ReactNode }) {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const p = ctx.perms;
  const cid = ctx.user.companyId;
  const company = await prisma.company.findUniqueOrThrow({ where: { id: cid } });
  const unread = await prisma.notification.count({ where: { userId: ctx.user.id, readAt: null } });
  let approvals = 0;
  if (ctx.kind === 'OWNER') {
    approvals =
      (await prisma.expense.count({ where: { companyId: cid, status: 'PENDING' } })) +
      (await prisma.repairEstimate.count({ where: { status: 'PENDING', issue: { companyId: cid } } })) +
      (await prisma.settlement.count({ where: { companyId: cid, status: 'PENDING' } }));
  }
  const returns = p.has('custody.manage') ? await prisma.custody.count({ where: { status: 'RETURN_REQUESTED', vehicle: { companyId: cid } } }) : 0;
  const G1 = t('التشغيل', 'Operations'), G2 = t('المال والبيانات', 'Money & data'), G3 = t('الإدارة', 'Admin');
  const items: (NavItem | false)[] = [
    { href: '/dashboard', label: t('الرئيسية', 'Overview') },
    p.has('vehicles.view') && { href: '/vehicles', label: t('السيارات', 'Vehicles'), group: G1 },
    p.has('custody.manage') && { href: '/custody', label: t('العهد والتسليم', 'Custody'), count: returns, group: G1 },
    (p.has('issues.view') || p.has('issues.manage')) && { href: '/issues', label: t('البلاغات', 'Issues'), group: G1 },
    p.has('contracts.view') && { href: '/contracts', label: t('العقود', 'Contracts'), group: G1 },
    p.has('map.view') && { href: '/map', label: t('الخريطة التجريبية', 'Demo map'), group: G1 },
    ctx.kind === 'OWNER' && { href: '/approvals', label: t('الاعتمادات', 'Approvals'), count: approvals, group: G2 },
    p.has('costs.view') && { href: '/expenses', label: t('المصاريف والتسويات', 'Expenses'), group: G2 },
    p.has('fuel.view') && { href: '/fuel', label: t('الوقود', 'Fuel'), group: G2 },
    (p.has('orders.import') || p.has('reports.view')) && { href: '/orders', label: t('الطلبات والمطابقة', 'Orders & matching'), group: G2 },
    p.has('reports.view') && { href: '/compare', label: t('مقارنة السيارات', 'Compare vehicles'), group: G2 },
    p.has('reports.view') && { href: '/reports', label: t('التقارير', 'Reports'), group: G2 },
    p.has('users.view') && { href: '/users', label: t('المستخدمون والأدوار', 'Users & roles'), group: G3 },
    (p.has('settings.manage') || p.has('roles.manage')) && { href: '/settings', label: t('الإعدادات', 'Settings'), group: G3 },
    p.has('audit.view') && { href: '/activity', label: t('سجل النشاط', 'Activity log'), group: G3 },
    { href: '/notifications', label: t('التنبيهات', 'Notifications'), count: unread, group: G3 },
  ];
  const back = (await headers()).get('x-pathname') ?? '/dashboard';
  const flash = (await cookies()).get('masar_flash')?.value ?? null;
  const initials = ctx.user.name.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('');
  const demoTag = company.isDemo ? (
    <span className="demo-tag" title={t('بيانات اختبار محلية، ليست بيانات عميل.', 'Local test data, not customer data.')}><i aria-hidden="true" />{t('نسخة تجريبية — بيانات مصطنعة', 'Demo — synthetic data')}</span>
  ) : null;
  const bell = (
    <Link href="/notifications" className="tb-btn icon-only" aria-label={t(`التنبيهات (${unread})`, `Notifications (${unread})`)}>
      <Bell size={18} strokeWidth={1.75} aria-hidden="true" />{unread ? <em className="dot-count">{unread}</em> : null}
    </Link>
  );
  return (
    <>
    <Flash raw={flash} close={t('إغلاق', 'Close')} />
    <Shell
      items={items.filter(Boolean) as NavItem[]}
      menuLabel={t('القائمة', 'Menu')}
      moreLabel={t('المزيد', 'More')}
      closeLabel={t('إغلاق القائمة', 'Close menu')}
      skipLabel={t('تخطَّ إلى المحتوى', 'Skip to content')}
      workspace={locale === 'ar' ? company.name : company.nameEn}
      brand={<Brand t={t} />}
      tools={
        <>
          {p.has('vehicles.view') && (
            <form className="search" role="search" method="get" action="/vehicles">
              <Search size={16} aria-hidden="true" />
              <input type="search" name="q" placeholder={t('ابحث برقم السيارة أو اللوحة أو المندوب', 'Search car, plate or driver')} aria-label={t('بحث في السيارات', 'Search vehicles')} />
            </form>
          )}
          {demoTag}
          {bell}
          <LangSwitch locale={locale} back={back} className="tb-btn" />
        </>
      }
      mobileTools={<>{demoTag}{bell}</>}
      foot={
        <div className="side-foot">
          <div className="account">
            <span className="avatar" aria-hidden="true">{initials}</span>
            <div><b>{ctx.user.name}</b><small>{locale === 'ar' ? ctx.roleName.ar : ctx.roleName.en}</small></div>
          </div>
          <div className="foot-actions">
            <LangSwitch locale={locale} back={back} className="side-btn" />
            <Link href="/change-password" className="side-btn"><KeyRound size={16} aria-hidden="true" />{t('كلمة المرور', 'Password')}</Link>
            <form action={logoutAction}><button className="side-btn" type="submit"><LogOut size={16} className="flip" aria-hidden="true" />{t('خروج', 'Sign out')}</button></form>
          </div>
        </div>
      }
    >
      {children}
    </Shell>
    </>
  );
}
