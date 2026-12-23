-- إضافات وتصحيح بيانات فقط: لا حذف ولا إعادة بناء لأي جدول قائم.

-- استيراد بيانات البداية (السيارات والمناديب والعهد السابقة): دفعة معاينة ثم اعتماد.
-- rows يُفرغ بعد الاعتماد أو الإلغاء، فلا تبقى نسخة ثانية من الأسماء والأرقام.
CREATE TABLE "SetupImport" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "fileName" TEXT NOT NULL,
    "fileHash" TEXT NOT NULL,
    "status" TEXT NOT NULL,
    "totalRows" INTEGER NOT NULL,
    "validRows" INTEGER NOT NULL,
    "errorRows" INTEGER NOT NULL,
    "existingRows" INTEGER NOT NULL,
    "rows" TEXT NOT NULL,
    "issues" TEXT NOT NULL,
    "createdById" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "committedAt" DATETIME
);
CREATE INDEX "SetupImport_companyId_status_idx" ON "SetupImport"("companyId", "status");

-- هوية مزوّد التتبّع: AWTL. المفتاح القديم كان اختصارًا غير صحيح.
UPDATE "ProviderLink" SET "provider" = 'AWTL' WHERE "provider" = 'AWL';
UPDATE "SyncRun" SET "provider" = 'AWTL' WHERE "provider" = 'AWL';
UPDATE "ProviderVehicle" SET "provider" = 'AWTL' WHERE "provider" = 'AWL';
UPDATE "VehiclePosition" SET "provider" = 'AWTL' WHERE "provider" = 'AWL';

-- مستندات محفوظة لم تُربط بسجلها، فكانت القوائم تعرضها «بلا مستند».
UPDATE "Expense" SET "docAttachmentId" = (SELECT MIN(a."id") FROM "Attachment" a WHERE a."entity" = 'expense' AND a."entityId" = "Expense"."id" AND a."companyId" = "Expense"."companyId") WHERE "docAttachmentId" IS NULL;
UPDATE "Settlement" SET "docAttachmentId" = (SELECT MIN(a."id") FROM "Attachment" a WHERE a."entity" = 'settlement' AND a."entityId" = "Settlement"."id" AND a."companyId" = "Settlement"."companyId") WHERE "docAttachmentId" IS NULL;
