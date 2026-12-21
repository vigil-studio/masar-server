import { NextResponse, type NextRequest } from 'next/server';
// يمرر المسار الحالي للخادم (لزر تغيير اللغة). لا يقرر الصلاحيات: التحقق يتم في الخادم لكل عملية.
export function middleware(req: NextRequest) {
  const h = new Headers(req.headers);
  h.set('x-pathname', req.nextUrl.pathname + req.nextUrl.search);
  return NextResponse.next({ request: { headers: h } });
}
export const config = { matcher: ['/((?!_next|api|favicon).*)'] };
