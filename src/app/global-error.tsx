'use client';
import './globals.css';
import { ErrorView } from '@/components/ErrorView';

/** آخر خط: خطأ في الهيكل الجذري نفسه. يرسم وسمي html وbody لأن الهيكل لم يُرسم. */
export default function GlobalError(p: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="ar" dir="rtl">
      <body><ErrorView {...p} full /></body>
    </html>
  );
}
