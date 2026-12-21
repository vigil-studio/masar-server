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
  return (
    <>
    <Flash raw={flash} close={t('إغلاق', 'Close')} />
    <Shell
      items={items.filter(Boolean) as NavItem[]}
      menuLabel={t('القائمة', 'Menu')}
      brand={
        <Link href="/dashboard" className="brand">
          <i /> <b>{t('مسار', 'MASAR')}</b> <span>by VIGIL</span>
        </Link>
      }
      side={
        <div className="side-foot">
          <div className="who">{ctx.user.name}</div>
          <div className="role">{locale === 'ar' ? ctx.roleName.ar : ctx.roleName.en}</div>
          <div className="row mt-s" style={{ gap: 14 }}>
            <Link href="/change-password" className="small" style={{ color: '#cfc9ba' }}>{t('كلمة المرور', 'Password')}</Link>
            <form action={logoutAction}><button className="linkbtn small">{t('خروج', 'Sign out')}</button></form>
          </div>
          <div className="mt-s"><LangSwitch locale={locale} back={back} className="btn small dark" /></div>
        </div>
      }
    >
      <div className="topbar">
        {company.isDemo && <span className="demo-tag">{t('بيانات تجريبية', 'Demo data')}</span>}
        <span className="company">{locale === 'ar' ? company.name : company.nameEn}</span>
      </div>
      {children}
    </Shell>
    </>
  );
}
