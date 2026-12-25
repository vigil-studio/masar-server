'use client';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense } from 'react';

function Here() {
  const path = usePathname(), q = useSearchParams().toString();
  return <input type="hidden" name="back" value={q ? `${path}?${q}` : path} />;
}
/** الصفحة المعروضة الآن. الهيكل المشترك لا يُعاد رسمه عند التنقل، فقيمة الخادم تبقى أول صفحة فُتحت. */
export function BackField({ initial }: { initial: string }) {
  return <Suspense fallback={<input type="hidden" name="back" value={initial} />}><Here /></Suspense>;
}
