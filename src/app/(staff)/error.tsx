'use client';
import { ErrorView } from '@/components/ErrorView';

/** خطأ في صفحة موظف: يبقى التنقل ظاهرًا، ويُستبدل المحتوى فقط */
export default function StaffError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView {...p} />;
}
