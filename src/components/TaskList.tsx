import Link from 'next/link';
import { CarFront, ClipboardCheck, Files, FileText, Fuel, Gauge, TriangleAlert, Undo2, Wrench } from 'lucide-react';
import type { Task } from '@/server/tasks';

const ICON = { approve: ClipboardCheck, return: Undo2, issues: Wrench, accidents: CarFront, documents: Files, conflict: Fuel, contract: FileText, km: Gauge, odometer: Gauge, unusable: TriangleAlert };

/** صفوف مهام: وصف، سياقه، وزر باسمه. الاعتماد وحده بلون الإجراء الأساسي. */
export function TaskList({ tasks }: { tasks: Task[] }) {
  return (
    <ol className="tasks">
      {tasks.map((a, i) => { const I = ICON[a.kind]; return (
        <li key={i} className={a.sev}>
          <span className="tk-ic"><I size={17} strokeWidth={1.75} aria-hidden="true" /></span>
          <div className="tk-t"><b>{a.text}</b>{a.meta && <small>{a.meta}</small>}</div>
          <Link className={`btn sm ${i === 0 && a.kind === 'approve' ? 'primary' : ''}`} href={a.href}>{a.act}</Link>
        </li>
      ); })}
    </ol>
  );
}
