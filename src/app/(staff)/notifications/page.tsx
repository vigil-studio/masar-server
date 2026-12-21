import { staffCtx } from '@/lib/current';
import { getT, fmtTime } from '@/lib/i18n';
import { prisma } from '@/lib/db';
import { Empty, Head } from '@/components/ui';
import { markReadAction } from '@/app/actions/admin';

export default async function Notifications() {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const list = await prisma.notification.findMany({ where: { userId: ctx.user.id }, orderBy: { createdAt: 'desc' }, take: 100 });
  const unread = list.filter((n) => !n.readAt).length;
  return (
    <>
      <Head title={t('التنبيهات', 'Notifications')} actions={unread > 0 && <form action={markReadAction}><input type="hidden" name="all" value="1" /><button className="btn">{t('تعليم الكل كمقروء', 'Mark all read')}</button></form>} />
      <section className="card flush">
        {list.length === 0 ? <Empty title={t('لا توجد تنبيهات', 'No notifications')} /> : (
          <ul className="notif-list">
            {list.map((n) => (
              <li key={n.id} className={n.readAt ? '' : 'unread'}>
                <form action={markReadAction}>
                  <input type="hidden" name="id" value={n.id} /><input type="hidden" name="link" value={n.link ?? '/notifications'} />
                  <button className="notif-btn">
                    <b>{n.title}</b>
                    {n.body && <span className="small muted">{n.body}</span>}
                    <span className="tiny muted">{fmtTime(n.createdAt, locale)}</span>
                  </button>
                </form>
              </li>
            ))}
          </ul>
        )}
      </section>
    </>
  );
}
