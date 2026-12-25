'use client';
import { ErrorView } from '@/components/ErrorView';

/** خطأ في صفحة المندوب: يبقى التنقل ظاهرًا، ويُستبدل المحتوى فقط */
export default function DriverError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView {...p} />;
}
