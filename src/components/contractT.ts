export const contractT = (t: (a: string, e: string) => string) => ({
  save: t('حفظ العقد', 'Save contract'), number: t('رقم العقد', 'Contract number'), office: t('مكتب التأجير', 'Rental office'), choose: t('اختر', 'Choose'),
  start: t('بداية العقد', 'Start date'), end: t('نهاية العقد', 'End date'), basis: t('أساس التسعير', 'Pricing basis'), monthly: t('شهري', 'Monthly'), daily: t('يومي', 'Daily'), fixed: t('مبلغ لفترة محددة', 'Fixed period amount'),
  basisHint: t('يحتاج تأكيدًا من الجهة. لا تُحسب أجزاء الشهر تلقائيًا: سجل الإيجار يُعدّ بمبلغ وفترة محددين.', 'Needs confirmation from the client. Partial months are not computed automatically: rent records use a stated amount and period.'),
  pricingNote: t('ملاحظة التسعير', 'Pricing note'), pricingNoteDefault: t('افتراض تسعير تجريبي — يحتاج تأكيدًا', 'Demo pricing assumption — needs confirmation'),
  vehicles: t('السيارات ومبلغ الإيجار لكل سيارة', 'Vehicles and rent per vehicle'), vehicle: t('السيارة', 'Vehicle'), rent: t('الإيجار شامل الضريبة', 'Rent incl. VAT'), odo: t('عداد البداية (اختياري)', 'Start odometer (optional)'),
  addVehicle: t('إضافة سيارة', 'Add vehicle'), remove: t('حذف', 'Remove'), services: t('الخدمات المشمولة وشروطها', 'Included services and terms'), terms: t('الشروط والاستثناءات', 'Terms & exclusions'),
  km: t('حد الكيلومترات (اختياري)', 'Km limit (optional)'), kmNone: t('بلا حد', 'No limit'), kmScope: t('نطاق الحد', 'Limit scope'), kmTotal: t('للعقد كله', 'Whole contract'), kmMonth: t('لكل شهر', 'Per month'),
  kmScopeHint: t('مطلوب عند وجود حد: حدّد كما ينص العقد.', 'Required when a limit is set: as stated in the contract.'), alertDays: t('التنبيه قبل الانتهاء (يوم)', 'Alert before end (days)'),
  files: t('نسخة العقد (اختياري)', 'Contract copy (optional)'), notes: t('ملاحظات', 'Notes'),
});
