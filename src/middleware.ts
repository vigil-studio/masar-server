import { NextResponse, type NextRequest } from 'next/server';

const dev = process.env.NODE_ENV !== 'production';
/** السكربتات: ملفات المنصة، وما يحمل رمز هذا الطلب فقط. سكربت يُدسّ في الصفحة لا يعرف الرمز فلا يعمل. */
const csp = (nonce: string) => [
  "default-src 'self'",
  `script-src 'self' 'nonce-${nonce}'${dev ? " 'unsafe-eval'" : ''}`,
  "script-src-attr 'none'",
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

// يمرر المسار الحالي للخادم (لزر تغيير اللغة)، ويضع سياسة أمان المحتوى. لا يقرر الصلاحيات: التحقق يتم في الخادم لكل عملية.
export function middleware(req: NextRequest) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18)))), policy = csp(nonce);
  const h = new Headers(req.headers);
  h.set('x-pathname', req.nextUrl.pathname + req.nextUrl.search);
  h.set('content-security-policy', policy); // يقرؤها Next ويضع الرمز على سكربتاته
  const res = NextResponse.next({ request: { headers: h } });
  res.headers.set('Content-Security-Policy', policy);
  return res;
}
export const config = { matcher: ['/((?!_next|api|favicon).*)'] };
