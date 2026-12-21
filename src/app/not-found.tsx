import Link from 'next/link';
import { getT } from '@/lib/i18n';
export default async function NotFound() {
  const { t } = await getT();
  return (
    <main className="auth-form" style={{ minHeight: '100dvh' }}>
      <div className="box card">
        <h1 style={{ fontSize: 22, marginTop: 0 }}>{t('الصفحة غير موجودة', 'Page not found')}</h1>
        <p className="muted">{t('العنصر غير موجود أو لا تملك صلاحية الوصول إليه.', 'It does not exist, or you do not have access.')}</p>
        <Link className="btn primary" href="/">{t('العودة للرئيسية', 'Back to home')}</Link>
      </div>
    </main>
  );
}
