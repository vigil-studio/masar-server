'use client';
import { ErrorView } from '@/components/ErrorView';

/** خطأ في صفحة خارج هيكل الموظفين والمندوب، أو في الهيكل نفسه */
export default function RootError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return <ErrorView {...p} full />;
}
