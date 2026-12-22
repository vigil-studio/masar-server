import { DomainError } from './errors';

/** نسخة العرض المستضافة فقط (ONLINE_DEMO=1 يضبطه scripts/online-start.mjs). لا أثر لها في التشغيل العادي. */
export const isOnlineDemo = () => process.env.ONLINE_DEMO === '1';
export const DEMO_ACCOUNTS = [
  { phone: '0500000001', ar: 'المالك', en: 'Owner', arSub: 'يرى التكلفة ويعتمد المصاريف', enSub: 'Sees costs and approves expenses' },
  { phone: '0500000002', ar: 'مسؤول التشغيل', en: 'Operations', arSub: 'يدير العهد والبلاغات', enSub: 'Manages custody and issues' },
  { phone: '0500000011', ar: 'المندوب', en: 'Driver', arSub: 'يرى سيارته ويرفع بلاغًا', enSub: 'Sees their car and reports issues' },
];
/** حساب عرض مشترك بين الزوار؟ لا يُحسب عليه حد المحاولات لكل رقم، وإلا أقفله زائر واحد على الجميع. الحد العام يبقى. */
export const isSharedDemoAccount = (phone: string) => isOnlineDemo() && DEMO_ACCOUNTS.some((a) => a.phone === phone);
/** كلمة المرور مشتركة بين الزوار، فلا يُسمح لأحد بإقفال حساب العرض على غيره. */
export function assertDemoAccountOpen(phone: string) {
  if (isSharedDemoAccount(phone)) throw new DomainError('هذا حساب مشترك لنسخة العرض، ولا يمكن تعديله أو تغيير كلمة مروره.', 'This is a shared demo account. It cannot be changed.', 'FORBIDDEN');
}
