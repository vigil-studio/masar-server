-- مفاتيح المزوّدين التي يدخلها المالك من صفحة الربط. القيمة مشفّرة، ولا يُمس أي جدول قائم.
CREATE TABLE "ProviderCredential" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "sealed" TEXT NOT NULL,
    "updatedById" INTEGER NOT NULL,
    "updatedAt" DATETIME NOT NULL
);
CREATE UNIQUE INDEX "ProviderCredential_companyId_provider_key" ON "ProviderCredential"("companyId", "provider");
