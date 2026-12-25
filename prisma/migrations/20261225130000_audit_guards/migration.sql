-- إضافات فقط (أعمدة وفهارس جديدة)، لا تمس بيانات قائمة. داخل معاملة: تُطبَّق كلها أو لا يُطبَّق شيء.
BEGIN;
-- مفتاح نموذج البلاغ: إعادة الإرسال بعد انقطاع الرد لا تنشئ بلاغًا ثانيًا (كما في الحوادث)
ALTER TABLE "Issue" ADD COLUMN "clientKey" TEXT;
CREATE UNIQUE INDEX "Issue_companyId_clientKey_key" ON "Issue"("companyId", "clientKey");
-- قائمة البلاغات مرتبة بآخر تحديث، وسجل قراءات المندوب
CREATE INDEX "Issue_companyId_updatedAt_idx" ON "Issue"("companyId", "updatedAt");
CREATE INDEX "OdometerReading_byId_at_idx" ON "OdometerReading"("byId", "at");
-- عهد فترة محددة لحساب التكلفة
CREATE INDEX "Custody_driverId_startAt_idx" ON "Custody"("driverId", "startAt");
-- رقم نسخة المصروف: يزيد مع كل تصحيح، فلا يعتمد المالك نسخة غير التي رآها
ALTER TABLE "Expense" ADD COLUMN "rev" INTEGER NOT NULL DEFAULT 0;
COMMIT;
