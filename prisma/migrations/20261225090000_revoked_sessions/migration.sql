-- جلسات ورموز سُجّل خروجها قبل انتهاء مدتها (جدول جديد فقط، لا يمس بيانات قائمة)
CREATE TABLE "RevokedSession" (
    "sid" TEXT NOT NULL PRIMARY KEY,
    "expiresAt" DATETIME NOT NULL
);
CREATE INDEX "RevokedSession_expiresAt_idx" ON "RevokedSession"("expiresAt");
