/**
 * عنوان العميل لحد محاولات الدخول. لا نثق بترويسة X-Forwarded-For إلا خلف وكيل نملكه:
 * TRUST_PROXY=true يعني وكيلًا واحدًا، ورقم (مثل 2) يعني عدد الوكلاء المتتاليين أمام الخادم.
 * نأخذ العنوان الذي أضافه أبعد وكيل موثوق؛ ما قبله يكتبه العميل نفسه ولا يُصدَّق.
 * بلا TRUST_PROXY لا يوجد عنوان موثوق، فيبقى حد الرقم والحد العام.
 */
export function clientIp(xff: string | null): string | null {
  const v = process.env.TRUST_PROXY ?? '';
  const hops = v === 'true' ? 1 : /^[1-9]$/.test(v) ? Number(v) : 0;
  if (!hops || !xff) return null;
  const list = xff.split(',').map((s) => s.trim()).filter(Boolean);
  const ip = list[list.length - hops];
  return ip && /^[0-9A-Fa-f:.]{3,45}$/.test(ip) ? ip : null;
}
