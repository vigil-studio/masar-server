import type { NextConfig } from 'next';


const config: NextConfig = {
  serverExternalPackages: ['playwright-core', 'exceljs', '@prisma/client', 'bcryptjs'],
  // يطابق MAX_BODY في src/lib/limits.ts: مجموع الملفات 24 ميجابايت + هامش للحقول
  experimental: { serverActions: { bodySizeLimit: '25mb' }, middlewareClientMaxBodySize: '25mb' },
  poweredByHeader: false,
  async headers() {
    return [
      // ما لا يمر بالوسيط: لا صفحات فيه، فلا يُسمح بشيء
      { source: '/api/:path*', headers: [{ key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'" }] },
      // HSTS عند الوصول عبر https فقط (ترويسة الوكيل): التشغيل المحلي عبر http لا يتأثر
      { source: '/:path*', has: [{ type: 'header', key: 'x-forwarded-proto', value: 'https' }], headers: [{ key: 'Strict-Transport-Security', value: 'max-age=31536000' }] },
      {
        source: '/:path*',
        headers: [
          // Content-Security-Policy: في src/middleware.ts للصفحات (برمز جديد لكل طلب)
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
