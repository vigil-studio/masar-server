'use client';
import { useEffect, useSyncExternalStore } from 'react';
import { TriangleAlert } from 'lucide-react';

const noop = () => () => {};
/** لغة الصفحة من وسم html: الخادم لا يعرفها هنا، فيبدأ بالعربية ثم يصحّحها المتصفح بلا خطأ ترطيب */
const useEnglish = () => useSyncExternalStore(noop, () => document.documentElement.lang === 'en', () => false);

/**
 * شاشة الخطأ غير المتوقع: تقول ما حصل وما العمل، وتعطي رقمًا مرجعيًا يطابق سجل الخادم.
 * لا تعرض نص الخطأ نفسه: قد يحمل تفاصيل داخلية.
 */
export function ErrorView({ error, reset, full }: { error: Error & { digest?: string }; reset: () => void; full?: boolean }) {
  const en = useEnglish();
  const t = (ar: string, e: string) => (en ? e : ar);
  useEffect(() => { console.error('[page]', error.digest ?? error.message); }, [error]);
  const body = (
    <div className="state-box" role="alert">
      <TriangleAlert size={28} className="ic" aria-hidden="true" />
      <h1 style={{ fontSize: 22 }}>{t('تعذّر عرض هذه الصفحة', 'This page could not be shown')}</h1>
      <p className="muted">{t('حدث خطأ غير متوقع. بياناتك المحفوظة لم تتأثر. حاول مرة أخرى، وإن تكرر الخطأ أبلغ مسؤول المنصة.', 'An unexpected error occurred. Your saved data is not affected. Try again, and tell your administrator if it keeps happening.')}</p>
      {error.digest && <p className="small muted">{t('رقم مرجعي:', 'Reference:')} <code className="ltr">{error.digest}</code></p>}
      <div className="row" style={{ justifyContent: 'center' }}>
        <button type="button" className="btn primary" onClick={() => reset()}>{t('حاول مرة أخرى', 'Try again')}</button>
        {/* رابط عادي لا Link: تحميل كامل يخرج من حالة الخطأ حتى لو كان الخلل في الهيكل نفسه */}
        <a className="btn" href="/">{t('الرئيسية', 'Home')}</a>
      </div>
    </div>
  );
  return full ? <main className="auth-form"><div className="box card">{body}</div></main> : body;
}
