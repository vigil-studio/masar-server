/** قص نص عند حد من الأحرف لا من وحدات UTF-16: نصف رمز تعبيري يصل مختلفًا للخادم والمتصفح فيعيد React بناء الصفحة */
export function cut(s: string, n: number) {
  const a = [...s];
  return a.length > n ? a.slice(0, n).join('') + '…' : s;
}
/** أول حرفين من الاسم للصورة الرمزية */
export const initials = (name: string) => name.replace(/\(.*?\)/g, '').trim().split(/\s+/).slice(0, 2).map((w) => [...w][0] ?? '').join('');

/** المعدود بالعربية: واحد، اثنان، 3–10، 11 فأكثر، والمئات */
const arCount = (n: number, [one, two, few, many, hundred]: readonly [string, string, string, string, string]) => {
  const r = n % 100;
  return n === 1 ? one : n === 2 ? two : `${n} ${r >= 3 && r <= 10 ? few : r >= 11 ? many : hundred}`;
};
/** after: بعد حرف جر أو «خلال» (يومين لا يومان) */
export const arDays = (n: number, after = false) => arCount(n, ['يوم واحد', after ? 'يومين' : 'يومان', 'أيام', 'يومًا', 'يوم']);
export const arHours = (n: number) => arCount(n, ['ساعة واحدة', 'ساعتان', 'ساعات', 'ساعة', 'ساعة']);
export const enDays = (n: number) => `${n} day${n === 1 ? '' : 's'}`;
