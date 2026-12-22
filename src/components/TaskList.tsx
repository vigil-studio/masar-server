import Link from 'next/link';
import { ChevronRight, ClipboardCheck, FileText, Gauge, KeyRound, TriangleAlert, Wrench } from 'lucide-react';
import type { Task } from '@/server/tasks';

const ICON = { approve: ClipboardCheck, return: KeyRound, issues: Wrench, contract: FileText, km: Gauge, odometer: Gauge, unusable: TriangleAlert };

export function TaskList({ tasks }: { tasks: Task[] }) {
  return (
    <ol className="tasks">
      {tasks.map((a, i) => { const I = ICON[a.kind]; return (
        <li key={i} className={a.sev}><Link href={a.href}><I size={18} aria-hidden="true" /><span>{a.text}</span><ChevronRight size={16} className="chev flip" aria-hidden="true" /></Link></li>
      ); })}
    </ol>
  );
}
