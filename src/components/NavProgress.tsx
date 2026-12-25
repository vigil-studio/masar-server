'use client';
import { usePathname, useSearchParams } from 'next/navigation';
import { Suspense, useEffect } from 'react';

/**
 * شريط تقدّم رفيع أعلى الصفحة عند الانتقال لصفحة أخرى.
 * يظهر بعد 150ms فقط، فلا يُرى في الانتقال السريع، ويطمئن المستخدم على الشبكة البطيئة أن ضغطته وصلت.
 * الشكل كله في globals.css تحت html[data-nav].
 */
function Watch() {
  const path = usePathname(), query = useSearchParams().toString();
  // وصول الصفحة الجديدة يطفئ الشريط
  useEffect(() => { delete document.documentElement.dataset.nav; }, [path, query]);
  useEffect(() => {
    let giveUp: ReturnType<typeof setTimeout> | undefined;
    const off = () => { clearTimeout(giveUp); delete document.documentElement.dataset.nav; };
    const click = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const a = (e.target as Element | null)?.closest?.('a[href]') as HTMLAnchorElement | null;
      if (!a || a.target === '_blank' || a.hasAttribute('download') || a.origin !== location.origin || a.pathname.startsWith('/api/')) return;
      if (a.pathname === location.pathname && a.search === location.search) return; // نفس الصفحة أو رابط داخلها
      document.documentElement.dataset.nav = '1';
      clearTimeout(giveUp);
      giveUp = setTimeout(off, 15000); // لا يبقى الشريط للأبد إن انقطع الاتصال
    };
    // مرحلة الالتقاط: Link يستدعي preventDefault قبل أن يصل الحدث إلى document
    document.addEventListener('click', click, true);
    window.addEventListener('pageshow', off); // الرجوع من ذاكرة المتصفح
    return () => { document.removeEventListener('click', click, true); window.removeEventListener('pageshow', off); clearTimeout(giveUp); };
  }, []);
  return null;
}

export function NavProgress() {
  return <Suspense fallback={null}><Watch /></Suspense>;
}
