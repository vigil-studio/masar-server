import { cookies } from 'next/headers';
import { Flash } from '@/components/Flash';
import Link from 'next/link';
import { headers } from 'next/headers';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { endingContracts } from '@/server/alerts';
import { documentCounts } from '@/server/documents';
import { setupKinds } from '@/server/setup-import';
import { Shell, type NavItem, type Section } from '@/components/Nav';
import { LangSwitch } from '@/components/LangSwitch';
import { logoutAction } from '@/app/actions/auth';
import { Brand } from '@/components/brand';
import { Bell, ChevronDown, KeyRound, LogOut } from 'lucide-react';

/** أقسام واضحة: الرئيسية، الأسطول، العقود، البلاغات، المصاريف، التقارير. صفحات الإدارة تحت «المزيد». */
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
  const canIssues = p.has('issues.view') || p.has('issues.manage');
  const openIssues = canIssues ? await prisma.issue.count({ where: { companyId: cid, stage: { kind: { in: ['OPEN', 'WORKING'] } } } }) : 0;
  const ending = p.has('contracts.view') ? await endingContracts(cid) : 0;
  const openAccidents = p.has('accidents.view') ? await prisma.accident.count({ where: { companyId: cid, status: { not: 'CLOSED' } } }) : 0;
  const docs = p.has('documents.view') ? await documentCounts(cid) : null;
  const docsDue = docs ? docs.EXPIRED + docs.EXPIRING : 0;

  const opt = <T,>(c: unknown, v: T) => (c ? [v] : []);
  const sections: Section[] = [
    { key: 'home', href: '/dashboard', label: t('الرئيسية', 'Home'), match: ['/dashboard', '/tasks'] },
    ...opt(p.has('vehicles.view'), {
      key: 'fleet', href: '/vehicles', label: t('الأسطول', 'Fleet'), count: returns + docsDue, match: ['/vehicles', '/custody', '/map', '/documents'],
      children: [{ href: '/vehicles', label: t('السيارات', 'Vehicles') }, ...opt(p.has('custody.manage'), { href: '/custody', label: t('العهد والتسليم', 'Custody'), count: returns }), ...opt(docs, { href: '/documents', label: t('الوثائق', 'Documents'), count: docsDue })],
    }),
    ...opt(p.has('contracts.view'), { key: 'contracts', href: '/contracts', label: t('العقود', 'Contracts'), count: ending, match: ['/contracts'] }),
    ...opt(canIssues, { key: 'issues', href: '/issues', label: t('البلاغات', 'Issues'), count: openIssues, match: ['/issues'] }),
    ...opt(p.has('accidents.view'), { key: 'accidents', href: '/accidents', label: t('الحوادث', 'Accidents'), count: openAccidents, match: ['/accidents'] }),
    ...opt(p.has('costs.view') || ctx.kind === 'OWNER', {
      key: 'expenses', href: ctx.kind === 'OWNER' ? '/approvals' : '/expenses', label: t('المصاريف', 'Expenses'), count: approvals, match: ['/expenses', '/approvals', '/fuel'],
      children: [
        ...opt(ctx.kind === 'OWNER', { href: '/approvals', label: t('بانتظار الاعتماد', 'Awaiting approval'), count: approvals }),
        ...opt(p.has('costs.view'), { href: '/expenses', label: t('المصاريف والتسويات', 'Expenses & settlements') }),
        ...opt(p.has('fuel.view'), { href: '/fuel', label: t('الوقود', 'Fuel') }),
      ],
    }),
    ...opt(p.has('reports.view') || p.has('orders.import'), {
      key: 'reports', href: p.has('reports.view') ? '/reports' : '/orders', label: t('التقارير', 'Reports'), match: ['/reports', '/compare', '/orders'],
      children: [
        ...opt(p.has('reports.view'), { href: '/reports', label: t('التكلفة لكل سيارة', 'Cost per vehicle') }),
        ...opt(p.has('reports.view'), { href: '/compare', label: t('مقارنة السيارات', 'Compare vehicles') }),
        { href: '/orders', label: t('الطلبات والمطابقة', 'Orders & matching') },
      ],
    }),
  ];
  const extra: NavItem[] = [
    { href: '/notifications', label: t('التنبيهات', 'Notifications'), count: unread },
    ...opt(setupKinds(ctx).length, { href: '/import', label: t('استيراد بيانات البداية', 'Import starter data') }),
    ...opt(p.has('integrations.view'), { href: '/integrations', label: t('الربط مع المزوّدين', 'Integrations') }),
    ...opt(p.has('users.view'), { href: '/users', label: t('المستخدمون والأدوار', 'Users & roles') }),
    ...opt(p.has('settings.manage') || p.has('roles.manage'), { href: '/settings', label: t('الإعدادات', 'Settings') }),
    ...opt(p.has('audit.view'), { href: '/activity', label: t('سجل النشاط', 'Activity log') }),
  ];
  const back = (await headers()).get('x-pathname') ?? '/dashboard';
  const flash = (await cookies()).get('masar_flash')?.value ?? null;
  const initials = ctx.user.name.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => w[0]).join('');
  const role = locale === 'ar' ? ctx.roleName.ar : ctx.roleName.en;
  const demoTag = company.isDemo ? (
    <span className="demo-tag" title={t('بيانات اختبار محلية، ليست بيانات عميل.', 'Local test data, not customer data.')}><i aria-hidden="true" />{t('نسخة تجريبية — بيانات مصطنعة', 'Demo — synthetic data')}</span>
  ) : null;
  const who = <span className="who"><b>{ctx.user.name}</b><small>{role} · {locale === 'ar' ? company.name : company.nameEn}</small></span>;
  const signOut = <form action={logoutAction}><button className="menu-row" type="submit"><LogOut size={17} className="flip" aria-hidden="true" />{t('خروج', 'Sign out')}</button></form>;
  return (
    <>
    <Flash raw={flash} close={t('إغلاق', 'Close')} />
    <Shell
      sections={sections}
      extra={extra}
      workspace={locale === 'ar' ? company.name : company.nameEn}
      menuLabel={t('الأقسام', 'Sections')}
      adminLabel={t('الإدارة', 'Administration')}
      moreLabel={t('المزيد', 'More')}
      closeLabel={t('إغلاق', 'Close')}
      skipLabel={t('تخطَّ إلى المحتوى', 'Skip to content')}
      brand={<Brand t={t} />}
      tools={
        <>
          {company.isDemo && <>{demoTag}<span className="demo-dot"><i aria-hidden="true" />{t('بيانات مصطنعة', 'Synthetic data')}</span></>}
          <Link href="/notifications" className="tb-btn bell" aria-label={t(`التنبيهات (${unread})`, `Notifications (${unread})`)}>
            <Bell size={18} strokeWidth={1.75} aria-hidden="true" />{unread ? <em className="count">{unread}</em> : null}
          </Link>
          <span className="lang"><LangSwitch locale={locale} back={back} className="tb-btn" /></span>
          <details className="acct">
            <summary aria-label={t('الحساب', 'Account')}><span className="avatar" aria-hidden="true">{initials}</span><span className="acct-who">{role}</span><ChevronDown size={14} aria-hidden="true" /></summary>
            <div className="menu">
              {who}
              <Link href="/change-password" className="menu-row"><KeyRound size={17} strokeWidth={1.75} aria-hidden="true" />{t('تغيير كلمة المرور', 'Change password')}</Link>
              {signOut}
            </div>
          </details>
        </>
      }
      account={
        <div className="sheet-acct">
          {who}
          <LangSwitch locale={locale} back={back} className="menu-row" />
          <Link href="/change-password" className="sheet-row"><KeyRound size={18} strokeWidth={1.75} aria-hidden="true" />{t('تغيير كلمة المرور', 'Change password')}</Link>
          {signOut}
        </div>
      }
    >
      {children}
    </Shell>
    </>
  );
}
