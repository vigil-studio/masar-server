import '@fontsource/ibm-plex-sans-arabic/400.css';
import '@fontsource/ibm-plex-sans-arabic/500.css';
import '@fontsource/ibm-plex-sans-arabic/600.css';
import '@fontsource/ibm-plex-sans-arabic/700.css';
import '@fontsource/ibm-plex-sans/400.css';
import '@fontsource/ibm-plex-sans/600.css';
import '@fontsource/ibm-plex-sans/700.css';
import './globals.css';
import type { Metadata, Viewport } from 'next';
import { getLocale } from '@/lib/i18n';
import { NavProgress } from '@/components/NavProgress';

export const metadata: Metadata = {
  title: 'مسار | MASAR by VIGIL',
  description: 'منصة مراقبة سيارات التوصيل وتكاليفها',
  robots: { index: false, follow: false },
  // Safari في iPhone يحوّل الأرقام إلى روابط اتصال قبل أن تعمل الصفحة، فتختلف عما أرسله الخادم
  formatDetection: { telephone: false, date: false, address: false, email: false },
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#FFFFFF' };

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const locale = await getLocale();
  return (
    <html lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <body><NavProgress />{children}</body>
    </html>
  );
}
