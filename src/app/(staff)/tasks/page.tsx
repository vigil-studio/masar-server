import Link from 'next/link';
import { ArrowLeft } from 'lucide-react';
import { staffCtx } from '@/lib/current';
import { getT } from '@/lib/i18n';
import { loadTasks } from '@/server/tasks';
import { Head } from '@/components/ui';
import { TaskList } from '@/components/TaskList';

export default async function Tasks() {
  const ctx = await staffCtx();
  const { t, locale } = await getT();
  const tasks = await loadTasks(ctx, t, locale);
  return (
    <>
      <Link href="/dashboard" className="back"><ArrowLeft size={16} className="flip" aria-hidden="true" />{t('الرئيسية', 'Home')}</Link>
      <Head title={t('يحتاج إجراء', 'Needs action')} />
      {tasks.length ? <TaskList tasks={tasks} /> : <p className="muted">{t('لا شيء ينتظر الآن.', 'Nothing waiting right now.')}</p>}
    </>
  );
}
