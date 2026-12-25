// تسميات القيم بالعربية والإنجليزية (بدون مصطلحات تقنية في الواجهة)
type L = { ar: string; en: string; tone?: 'ok' | 'warn' | 'bad' | 'info' | 'hot' };
const m = (ar: string, en: string, tone?: L['tone']): L => ({ ar, en, tone });

export const OP_STATUS: Record<string, L> = {
  ACTIVE: m('صالحة للتشغيل', 'Roadworthy', 'ok'),
  STOPPED: m('متوقفة بسبب عطل', 'Stopped (fault)', 'bad'),
  IN_REPAIR: m('قيد الإصلاح', 'In repair', 'warn'),
  OUT_OF_SERVICE: m('خارج الخدمة', 'Out of service', 'info'),
};
/** الحالة المعروضة: تجمع الحالة التشغيلية مع العهدة دون خلطهما */
export function displayStatus(opStatus: string, custody: string | null | undefined): L {
  if (opStatus !== 'ACTIVE') return OP_STATUS[opStatus] ?? m(opStatus, opStatus);
  if (custody === 'ACTIVE' || custody === 'RETURN_REQUESTED') return m('مع مندوب', 'With driver', 'hot');
  if (custody === 'PENDING_PICKUP') return m('محجوزة بانتظار الاستلام', 'Reserved, awaiting pickup', 'info');
  return m('متاحة', 'Available', 'ok');
}
export const CUSTODY_STATUS: Record<string, L> = {
  PENDING_PICKUP: m('بانتظار الاستلام', 'Awaiting pickup', 'warn'),
  ACTIVE: m('بعهدة المندوب', 'With driver', 'ok'),
  RETURN_REQUESTED: m('طلب تسليم', 'Return requested', 'warn'),
  CLOSED: m('مغلقة', 'Closed', 'ok'),
  CANCELLED: m('ملغاة', 'Cancelled', 'info'),
};
export const OWNERSHIP: Record<string, L> = { RENTED: m('مستأجرة', 'Rented'), OWNED: m('مملوكة', 'Owned') };
export const PRICING: Record<string, L> = { MONTHLY: m('شهري', 'Monthly'), DAILY: m('يومي', 'Daily'), FIXED_PERIOD: m('مبلغ لفترة محددة', 'Fixed period amount') };
export const KM_SCOPE: Record<string, L> = { CONTRACT_TOTAL: m('للعقد كله', 'Whole contract'), PER_MONTH: m('لكل شهر', 'Per month') };
export const SERVICE: Record<string, L> = {
  PERIODIC_MAINTENANCE: m('الصيانة الدورية', 'Periodic maintenance'),
  BREAKDOWN_REPAIR: m('إصلاح الأعطال', 'Breakdown repair'),
  TIRES: m('الإطارات', 'Tires'),
  INSURANCE: m('التأمين', 'Insurance'),
  ROADSIDE: m('المساعدة على الطريق', 'Roadside assistance'),
  REPLACEMENT: m('السيارة البديلة', 'Replacement vehicle'),
  OTHER: m('أخرى', 'Other'),
};
export const ISSUE_TYPE: Record<string, L> = {
  BREAKDOWN: m('عطل', 'Breakdown'), PERIODIC: m('صيانة دورية', 'Periodic maintenance'), ACCIDENT: m('حادث', 'Accident'),
  TIRES: m('إطارات', 'Tires'), DAMAGE: m('تلفيات', 'Damage'), OTHER: m('أخرى', 'Other'),
};
export const ACCIDENT_STATUS: Record<string, L> = {
  NEW: m('جديد', 'New', 'hot'), REVIEW: m('قيد المراجعة', 'Under review', 'warn'), FOLLOW_UP: m('قيد المتابعة', 'In follow-up', 'warn'), CLOSED: m('مغلق', 'Closed', 'ok'),
};
export const DOC_TYPE: Record<string, L> = {
  OPERATION_CARD: m('بطاقة التشغيل', 'Operating card'), INSURANCE: m('التأمين', 'Insurance'), PERIODIC_INSPECTION: m('الفحص الدوري', 'Periodic inspection'), VEHICLE_LICENSE: m('رخصة السير', 'Vehicle registration (Istimara)'),
};
/** محسوبة من التاريخ المسجل في المنصة، وليست تحققًا من الجهة المصدرة */
export const DOC_STATUS: Record<string, L> = {
  VALID: m('سارية', 'Valid', 'ok'), EXPIRING: m('قريبة الانتهاء', 'Expiring soon', 'warn'), EXPIRED: m('منتهية', 'Expired', 'bad'),
  NO_EXPIRY: m('تاريخ الانتهاء غير مسجّل', 'Expiry date not recorded', 'info'), MISSING: m('غير مرفوعة', 'Not uploaded', 'info'),
};
export const PROVIDER: Record<string, L> = {
  WAIE: m('إدريس — نظام واعي', 'Aldrees — WAIE'), PETROAPP: m('بتروآب', 'PetroApp'), AWTL: m('AWTL — التتبّع', 'AWTL — tracking'),
  DEMO: m('مزوّد وقود تجريبي (أ)', 'Demo fuel provider (A)'), DEMO2: m('مزوّد وقود تجريبي (ب)', 'Demo fuel provider (B)'), DEMO_TRACK: m('تتبّع تجريبي', 'Demo tracking'),
};
export const SYNC_RESULT: Record<string, L> = { RUNNING: m('جارية', 'Running', 'info'), OK: m('نجحت', 'Succeeded', 'ok'), PARTIAL: m('نجحت مع ملاحظات', 'Succeeded with notes', 'warn'), FAILED: m('فشلت', 'Failed', 'bad') };
export const SYNC_ERROR: Record<string, L> = {
  NOT_CONNECTED: m('الربط غير مفعّل: يحتاج توثيق المزوّد وصلاحية من حساب الشركة.', 'Not connected: needs provider documentation and access from the company account.'),
  AUTH: m('المزوّد رفض صلاحية الدخول. راجع بيانات الربط.', 'The provider rejected the credentials. Check the connection details.'),
  RATE_LIMIT: m('تجاوزنا حد الطلبات لدى المزوّد. سنحاول لاحقًا.', 'Provider rate limit reached. Will retry later.'),
  TIMEOUT: m('لم يرد المزوّد في الوقت المحدد.', 'The provider did not respond in time.'),
  UNAVAILABLE: m('خدمة المزوّد غير متاحة الآن.', 'The provider service is unavailable right now.'),
  BAD_RESPONSE: m('رد المزوّد بصيغة غير متوقعة، فتوقفت المزامنة.', 'Unexpected provider response, so the sync stopped.'),
  INTERNAL: m('تعذّر حفظ البيانات داخل المنصة.', 'Could not save the data in the platform.'),
};
export const STAGE_KIND_TONE: Record<string, L['tone']> = { OPEN: 'hot', WORKING: 'warn', CLOSED: 'ok', CANCELLED: 'info' };
export const COVERAGE: Record<string, L> = {
  UNDECIDED: m('لم يُحدد الشمول', 'Coverage not set', 'info'),
  COVERED: m('مشمول بالعقد', 'Covered by contract', 'ok'),
  NOT_COVERED: m('غير مشمول', 'Not covered', 'warn'),
};
export const EXP_STATUS: Record<string, L> = {
  PENDING: m('بانتظار الاعتماد', 'Pending approval', 'warn'),
  APPROVED: m('معتمد', 'Approved', 'ok'),
  REJECTED: m('مرفوض', 'Rejected', 'bad'),
  RETURNED: m('معاد للمراجعة', 'Returned for review', 'warn'),
};
export const EST_STATUS: Record<string, L> = { PENDING: m('بانتظار الموافقة', 'Pending', 'warn'), APPROVED: m('موافق عليه', 'Approved', 'ok'), REJECTED: m('مرفوض', 'Rejected', 'bad') };
export const SOURCE: Record<string, L> = {
  MANUAL: m('إدخال المسؤول', 'Entered by staff'), CONTRACT: m('العقد', 'Contract'), FUEL_PROVIDER: m('مزوّد الوقود', 'Fuel provider'), ISSUE: m('فاتورة بلاغ', 'Issue invoice'),
};
export const VAT_MODE: Record<string, L> = { INCLUSIVE: m('المبلغ شامل الضريبة', 'Amount includes VAT'), EXCLUSIVE: m('المبلغ قبل الضريبة', 'Amount before VAT'), EXEMPT: m('غير خاضع للضريبة', 'Not subject to VAT') };
export const SETTLE_KIND: Record<string, L> = { DISCOUNT: m('خصم', 'Discount'), REFUND: m('استرداد', 'Refund') };
export const READING_SOURCE: Record<string, L> = {
  PICKUP: m('عند الاستلام', 'At pickup'), RETURN: m('عند التسليم', 'At return'), DRIVER: m('تحديث المندوب', 'Driver update'),
  MANUAL: m('إدخال المسؤول', 'Staff entry'), CORRECTION: m('تصحيح', 'Correction'),
};
export const ROLE_KIND: Record<string, L> = { OWNER: m('مالك', 'Owner'), STAFF: m('إدارة', 'Staff'), DRIVER: m('مندوب', 'Driver') };
export const ORDERS_STATUS: Record<string, L> = {
  OK: m('مكتملة', 'Complete', 'ok'), NO_ORDERS: m('لا طلبات في الفترة', 'No orders in period', 'info'),
  NO_REPORT: m('لا يوجد تقرير طلبات', 'No orders report', 'info'), INCOMPLETE: m('بيانات الطلبات ناقصة', 'Orders data incomplete', 'warn'),
};
export const MATCH_REASON: Record<string, L> = {
  NO_CUSTODY: m('لا توجد عهدة موثقة في ذلك الوقت', 'No documented custody at that time'),
  MULTI_VEHICLE: m('استخدم المندوب أكثر من سيارة في اليوم', 'Driver used more than one vehicle that day'),
  UNKNOWN_DRIVER: m('رقم مندوب غير معروف', 'Unknown driver ID'),
};
export function lbl(map: Record<string, L>, key: string | null | undefined, locale: 'ar' | 'en') {
  if (!key) return '—';
  const v = map[key];
  return v ? v[locale] : key;
}

export const SETUP_KIND: Record<string, L> = { VEHICLES: m('السيارات', 'Vehicles'), DRIVERS: m('المناديب', 'Drivers'), CUSTODY: m('العهد السابقة', 'Past custody') };
export const AUDIT_ACTION: Record<string, L> = {
  'user.create': m('إنشاء مستخدم', 'User created'), 'user.update': m('تعديل مستخدم', 'User updated'), 'user.activate': m('تفعيل مستخدم', 'User activated'),
  'user.deactivate': m('تعطيل مستخدم', 'User deactivated'), 'user.reset_password': m('إعادة تعيين كلمة المرور', 'Password reset'), 'user.change_password': m('تغيير كلمة المرور', 'Password changed'),
  'role.create': m('إنشاء دور', 'Role created'), 'role.update': m('تعديل صلاحيات دور', 'Role permissions changed'),
  'vehicle.create': m('إضافة سيارة', 'Vehicle added'), 'vehicle.update': m('تعديل بيانات السيارة', 'Vehicle edited'), 'vehicle.status': m('تغيير الحالة التشغيلية', 'Status changed'),
  'vehicle.archive': m('أرشفة سيارة', 'Vehicle archived'), 'vehicle.unarchive': m('إعادة سيارة من الأرشيف', 'Vehicle restored'),
  'odometer.manual': m('قراءة عداد يدوية', 'Manual odometer reading'), 'odometer.correct': m('تصحيح قراءة عداد', 'Odometer corrected'),
  'custody.assign': m('تعيين سيارة لمندوب', 'Vehicle assigned'), 'custody.pickup': m('تأكيد الاستلام من المندوب', 'Pickup confirmed by driver'),
  'custody.pickup_on_behalf': m('توثيق الاستلام بالنيابة', 'Pickup documented on behalf'), 'custody.return_request': m('طلب تسليم', 'Return requested'),
  'custody.return_request_on_behalf': m('طلب تسليم بالنيابة', 'Return requested on behalf'), 'custody.return_reject': m('رفض طلب تسليم', 'Return request rejected'),
  'custody.close': m('اعتماد التسليم وإغلاق العهدة', 'Return approved, custody closed'), 'custody.cancel': m('إلغاء تعيين', 'Assignment cancelled'),
  'accident.create': m('تسجيل حادث', 'Accident recorded'), 'accident.status': m('تغيير حالة حادث', 'Accident status changed'), 'accident.assign': m('إسناد حادث', 'Accident assigned'),
  'accident.update': m('تعديل بيانات حادث', 'Accident edited'), 'accident.link_issue': m('ربط بلاغ إصلاح بحادث', 'Repair issue linked to accident'), 'accident.files': m('إرفاق ملفات بحادث', 'Files added to accident'),
  'document.upload': m('رفع وثيقة سيارة', 'Vehicle document uploaded'), 'document.replace': m('استبدال وثيقة سيارة', 'Vehicle document replaced'),
  'integration.enable': m('تشغيل ربط', 'Integration started'), 'integration.disable': m('إيقاف ربط', 'Integration stopped'), 'integration.sync': m('مزامنة مزوّد', 'Provider sync'),
  'integration.credentials': m('حفظ مفاتيح ربط', 'Provider keys saved'), 'integration.credentials.clear': m('إزالة مفاتيح ربط', 'Provider keys removed'), 'integration.map': m('ربط سيارة برقم المزوّد', 'Vehicle mapped to provider ID'), 'integration.unmap': m('إلغاء ربط سيارة برقم المزوّد', 'Vehicle mapping removed'), 'fuel.conflict': m('حسم تعارض وقود', 'Fuel conflict resolved'),
  'office.create': m('إضافة مكتب تأجير', 'Rental office added'), 'office.update': m('تعديل مكتب تأجير', 'Rental office edited'),
  'contract.create': m('إضافة عقد', 'Contract added'), 'contract.update': m('تعديل عقد', 'Contract edited'), 'contract.archive': m('أرشفة عقد', 'Contract archived'), 'contract.unarchive': m('إعادة عقد', 'Contract restored'),
  'issue.create': m('بلاغ جديد', 'Issue reported'), 'issue.stage': m('تغيير مرحلة بلاغ', 'Issue stage changed'), 'issue.assign': m('إسناد بلاغ', 'Issue assigned'), 'issue.update': m('تحديث تفاصيل بلاغ', 'Issue details updated'),
  'estimate.create': m('تقدير إصلاح', 'Repair estimate'), 'estimate.approve': m('موافقة على تقدير', 'Estimate approved'), 'estimate.reject': m('رفض تقدير', 'Estimate rejected'),
  'expense.create': m('تسجيل مصروف', 'Expense recorded'), 'expense.approve': m('اعتماد مصروف', 'Expense approved'), 'expense.reject': m('رفض مصروف', 'Expense rejected'),
  'expense.return': m('إعادة مصروف للمراجعة', 'Expense returned for review'), 'expense.correct': m('تصحيح مصروف', 'Expense corrected'), 'expense.reopen': m('إعادة فتح عملية وقود', 'Fuel transaction reopened'), 'expense.rent_prepare': m('إعداد سجل إيجار', 'Rent record prepared'),
  'settlement.create': m('تسجيل تسوية', 'Settlement recorded'), 'settlement.approve': m('اعتماد تسوية', 'Settlement approved'), 'settlement.reject': m('رفض تسوية', 'Settlement rejected'), 'settlement.void': m('إلغاء تسوية معتمدة', 'Approved settlement voided'),
  'fuel.sync': m('جلب سجلات الوقود', 'Fuel records fetched'), 'orders.import': m('استيراد تقرير طلبات', 'Order report imported'), 'orders.replace': m('استبدال تقرير طلبات', 'Order report replaced'), 'orders.close_rejected': m('إغلاق صفوف مرفوضة', 'Rejected rows closed'),
  'settings.update': m('تعديل الإعدادات', 'Settings changed'), 'stage.update': m('تعديل مراحل البلاغات', 'Issue stages changed'), 'stage.create': m('إضافة مرحلة بلاغ', 'Issue stage added'), 'category.update': m('تعديل تصنيف مصروف', 'Expense category changed'), 'category.create': m('إضافة تصنيف مصروف', 'Expense category added'),
  'attachment.add': m('إضافة مرفقات', 'Attachments added'), 'report.export': m('تصدير تقرير', 'Report exported'),
  'company.init': m('تهيئة شركة ومالك أول', 'Company and first owner created'), 'setup.vehicles': m('استيراد سيارات', 'Vehicles imported'), 'setup.drivers': m('استيراد مناديب', 'Drivers imported'), 'setup.custody': m('استيراد عهد سابقة', 'Past custody imported'), 'user.issue_passwords': m('إصدار كلمات مرور مؤقتة', 'Temporary passwords issued'),
  'demo.seed': m('تهيئة البيانات التجريبية', 'Demo data initialised'),
};

/** سجل البلاغ يحفظ اسم المرحلة بالعربية وقت التغيير: نعرضه بلغة الواجهة، والاسم الذي لم يعد موجودًا يبقى كما حُفظ. */
export function stageName(stages: { nameAr: string; nameEn: string }[], v: string | null, locale: 'ar' | 'en') {
  return (locale === 'en' && stages.find((s) => s.nameAr === v)?.nameEn) || (v ?? '');
}
