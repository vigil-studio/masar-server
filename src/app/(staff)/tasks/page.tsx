import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { loadTasks } from '@/server/tasks';
import { Empty, Head } from '@/components/ui';
import { TaskList } from '@/components/TaskList';

export default async function Tasks() {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const tasks = await loadTasks(ctx, t, locale);
  return (
    <>
      <Head title={t('يحتاج إجراء', 'Needs action')} crumbs={[{ href: '/dashboard', label: t('الرئيسية', 'Home') }]} sub={t('الأهم أولًا', 'Most urgent first')} />
      <section className="panel-x tasks-page">{tasks.length ? <TaskList tasks={tasks} /> : <Empty title={t('لا شيء ينتظر الآن', 'Nothing waiting right now')} />}</section>
    </>
  );
}
