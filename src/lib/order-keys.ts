/** المفاتيح الموحّدة لرقم الطلب واسم المصدر. مكان واحد للاستيراد ولحساب أثر الصفوف المرفوضة. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g;
/** الأرقام العربية (٠-٩) والفارسية (۰-۹) إلى لاتينية */
export const latinDigits = (s: string) => s.replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) & 0xf));
/** خلية من ملف الطلبات قبل أي تحقق: شكل واحد للحروف (NFKC) وأرقام لاتينية */
export const cell = (s: string | undefined) => latinDigits((s ?? '').normalize('NFKC')).replace(INVISIBLE, '').trim();
/**
 * معرّف الطلب بشكل واحد قبل التحقق والتخزين: ord-٥٠٠٠١ و ORD-50001 طلب واحد، و 50001.0 هو 50001، و 00123 هو 123 (Excel يحذف الأصفار من أول الرقم).
 * الحروف تُوحَّد كبيرة لأن المعرّفات المخزنة سابقًا كُتبت هكذا في الغالب، فتبقى مطابقة كما هي.
 */
export function orderKey(raw: string): string {
  const s = latinDigits(String(raw ?? '').normalize('NFKC')).replace(INVISIBLE, '').replace(/\s+/g, '').toUpperCase();
  return /^\d+(\.0+)?$/.test(s) ? s.replace(/\.0+$/, '').replace(/^0+(?=\d)/, '') : s;
}
/** اسم المصدر كما يُخزَّن لمصدر جديد: كما كتبه المستخدم، بلا مسافات زائدة ولا محارف مخفية */
export const cleanSource = (s: string) => String(s ?? '').normalize('NFKC').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim();
/** مفتاح المقارنة بين أسماء المصادر: يتجاهل حالة الأحرف والتشكيل والتطويل واختلاف كتابة الألف والياء والتاء المربوطة */
export const sourceKey = (s: string) => latinDigits(cleanSource(s)).toLowerCase().replace(/[\u064b-\u0652\u0640]/g, '').replace(/[أإآٱ]/g, 'ا').replace(/ى/g, 'ي').replace(/ة/g, 'ه');
