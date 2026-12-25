/**
 * حدود رفع الملفات، من مصدر واحد للمتصفح والخادم وواجهة API:
 * الملف الواحد 8 ميجابايت، وستة ملفات في المرة، ومجموعها 24 ميجابايت.
 * حد جسم الطلب في next.config.ts و/api/v1 مشتق من MAX_TOTAL مع هامش للحقول.
 */
export const MAX_FILE = 8 * 1024 * 1024;
export const MAX_FILES = 6;
export const MAX_TOTAL = 24 * 1024 * 1024;
export const MAX_BODY = MAX_TOTAL + 1024 * 1024;
/** حد جسم JSON: يكفي أكبر طلب مشروع (إضافة سيارات بالجملة) ولا يسمح بطلب يملأ الذاكرة */
export const MAX_JSON = 1024 * 1024;
