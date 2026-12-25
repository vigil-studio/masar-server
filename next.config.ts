import type { NextConfig } from 'next';

const dev = process.env.NODE_ENV !== 'production';
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  // بلاطات الخريطة التجريبية من OpenStreetMap (اعتماد خارجي موثّق في README)
  "img-src 'self' data: blob: https://tile.openstreetmap.org",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "frame-ancestors 'none'",
  "form-action 'self'",
].join('; ');

const config: NextConfig = {
  serverExternalPackages: ['playwright-core', 'exceljs', '@prisma/client', 'bcryptjs'],
  // يطابق MAX_BODY في src/lib/limits.ts: مجموع الملفات 24 ميجابايت + هامش للحقول
  experimental: { serverActions: { bodySizeLimit: '25mb' }, middlewareClientMaxBodySize: '25mb' },
  poweredByHeader: false,
  async headers() {
    return [
      // HSTS عند الوصول عبر https فقط (ترويسة الوكيل): التشغيل المحلي عبر http لا يتأثر
      { source: '/:path*', has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }], headers: [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] },
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Robots-Tag', value: 'noindex, nofollow' }, // منصة خاصة: لا تظهر في محركات البحث
          { key: 'Referrer-Policy', value: 'same-origin' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Permissions-Policy', value: 'camera=(self), geolocation=()' },
        ],
      },
    ];
  },
};
export default config;
