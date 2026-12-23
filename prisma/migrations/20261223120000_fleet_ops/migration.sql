-- إضافات فقط: جداول وفهارس جديدة. لا حذف ولا إعادة بناء لأي جدول قائم.
-- CreateTable
CREATE TABLE "Accident" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "number" INTEGER NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "custodyId" INTEGER,
    "driverId" INTEGER,
    "reporterId" INTEGER NOT NULL,
    "assigneeId" INTEGER,
    "occurredAt" DATETIME NOT NULL,
    "place" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "externalRef" TEXT,
    "externalBy" TEXT,
    "unusable" BOOLEAN NOT NULL DEFAULT false,
    "status" TEXT NOT NULL DEFAULT 'NEW',
    "closeReason" TEXT,
    "closedAt" DATETIME,
    "clientKey" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" DATETIME NOT NULL,
    CONSTRAINT "Accident_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Accident_custodyId_fkey" FOREIGN KEY ("custodyId") REFERENCES "Custody" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Accident_driverId_fkey" FOREIGN KEY ("driverId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "Accident_reporterId_fkey" FOREIGN KEY ("reporterId") REFERENCES "User" ("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    CONSTRAINT "Accident_assigneeId_fkey" FOREIGN KEY ("assigneeId") REFERENCES "User" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "AccidentEvent" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "accidentId" INTEGER NOT NULL,
    "kind" TEXT NOT NULL,
    "fromVal" TEXT,
    "toVal" TEXT,
    "note" TEXT,
    "byId" INTEGER NOT NULL,
    "at" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "AccidentEvent_accidentId_fkey" FOREIGN KEY ("accidentId") REFERENCES "Accident" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VehicleDocument" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "type" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "isCurrent" BOOLEAN NOT NULL DEFAULT true,
    "number" TEXT,
    "issuer" TEXT,
    "issueCalendar" TEXT,
    "issueInput" TEXT,
    "issueDate" TEXT,
    "expiryCalendar" TEXT,
    "expiryInput" TEXT,
    "expiryDate" TEXT,
    "notes" TEXT,
    "uploadedById" INTEGER NOT NULL,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "replacedAt" DATETIME,
    "replacedById" INTEGER,
    CONSTRAINT "VehicleDocument_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "ProviderLink" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT false,
    "lastAttemptAt" DATETIME,
    "lastSuccessAt" DATETIME,
    "lastErrorAt" DATETIME,
    "lastErrorCode" TEXT,
    "failures" INTEGER NOT NULL DEFAULT 0,
    "nextRetryAt" DATETIME,
    "cursor" TEXT,
    "lockedUntil" DATETIME
);

-- CreateTable
CREATE TABLE "SyncRun" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "trigger" TEXT NOT NULL,
    "result" TEXT NOT NULL,
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "fetched" INTEGER NOT NULL DEFAULT 0,
    "added" INTEGER NOT NULL DEFAULT 0,
    "duplicates" INTEGER NOT NULL DEFAULT 0,
    "unmatched" INTEGER NOT NULL DEFAULT 0,
    "conflicts" INTEGER NOT NULL DEFAULT 0,
    "invalid" INTEGER NOT NULL DEFAULT 0,
    "errorCode" TEXT,
    "startedAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "finishedAt" DATETIME
);

-- CreateTable
CREATE TABLE "ProviderVehicle" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "externalId" TEXT NOT NULL,
    "createdById" INTEGER,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ProviderVehicle_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "FuelTransaction" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "externalId" TEXT NOT NULL,
    "externalVehicleId" TEXT NOT NULL,
    "externalPlate" TEXT,
    "vehicleId" INTEGER,
    "at" DATETIME NOT NULL,
    "quantityMl" INTEGER,
    "amount" INTEGER NOT NULL,
    "station" TEXT,
    "documentRef" TEXT,
    "expenseId" INTEGER,
    "conflictWithId" INTEGER,
    "conflictState" TEXT NOT NULL DEFAULT 'NONE',
    "conflictNote" TEXT,
    "resolvedById" INTEGER,
    "resolvedAt" DATETIME,
    "providerChange" TEXT,
    "createdAt" DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "FuelTransaction_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle" ("id") ON DELETE SET NULL ON UPDATE CASCADE,
    CONSTRAINT "FuelTransaction_expenseId_fkey" FOREIGN KEY ("expenseId") REFERENCES "Expense" ("id") ON DELETE SET NULL ON UPDATE CASCADE
);

-- CreateTable
CREATE TABLE "VehiclePosition" (
    "id" INTEGER NOT NULL PRIMARY KEY AUTOINCREMENT,
    "companyId" INTEGER NOT NULL,
    "provider" TEXT NOT NULL,
    "vehicleId" INTEGER NOT NULL,
    "lat" REAL NOT NULL,
    "lng" REAL NOT NULL,
    "positionAt" DATETIME NOT NULL,
    "receivedAt" DATETIME NOT NULL,
    CONSTRAINT "VehiclePosition_vehicleId_fkey" FOREIGN KEY ("vehicleId") REFERENCES "Vehicle" ("id") ON DELETE RESTRICT ON UPDATE CASCADE
);

-- إضافة عمودين اختياريين بلا إعادة بناء للجدولين ولا مساس بالصفوف الحالية
ALTER TABLE "Issue" ADD COLUMN "accidentId" INTEGER REFERENCES "Accident" ("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "Expense" ADD COLUMN "accidentId" INTEGER REFERENCES "Accident" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Issue_companyId_stageId_updatedAt_idx" ON "Issue"("companyId", "stageId", "updatedAt");
CREATE INDEX "Issue_vehicleId_createdAt_idx" ON "Issue"("vehicleId", "createdAt");
CREATE INDEX "Issue_reporterId_idx" ON "Issue"("reporterId");
CREATE INDEX "Issue_assigneeId_idx" ON "Issue"("assigneeId");
CREATE INDEX "Issue_accidentId_idx" ON "Issue"("accidentId");
CREATE INDEX "Expense_companyId_status_serviceStart_idx" ON "Expense"("companyId", "status", "serviceStart");
CREATE INDEX "Expense_companyId_serviceStart_serviceEnd_idx" ON "Expense"("companyId", "serviceStart", "serviceEnd");
CREATE INDEX "Expense_vehicleId_serviceStart_idx" ON "Expense"("vehicleId", "serviceStart");
CREATE INDEX "Expense_issueId_idx" ON "Expense"("issueId");
CREATE INDEX "Expense_accidentId_idx" ON "Expense"("accidentId");
CREATE INDEX "Expense_contractId_idx" ON "Expense"("contractId");
CREATE INDEX "Accident_companyId_status_occurredAt_idx" ON "Accident"("companyId", "status", "occurredAt");
CREATE INDEX "Accident_companyId_occurredAt_idx" ON "Accident"("companyId", "occurredAt");
CREATE INDEX "Accident_vehicleId_occurredAt_idx" ON "Accident"("vehicleId", "occurredAt");
CREATE INDEX "Accident_reporterId_idx" ON "Accident"("reporterId");
CREATE INDEX "Accident_assigneeId_idx" ON "Accident"("assigneeId");
CREATE UNIQUE INDEX "Accident_companyId_number_key" ON "Accident"("companyId", "number");
CREATE UNIQUE INDEX "Accident_companyId_clientKey_key" ON "Accident"("companyId", "clientKey");
CREATE INDEX "AccidentEvent_accidentId_at_idx" ON "AccidentEvent"("accidentId", "at");
CREATE INDEX "VehicleDocument_companyId_isCurrent_type_expiryDate_idx" ON "VehicleDocument"("companyId", "isCurrent", "type", "expiryDate");
CREATE UNIQUE INDEX "VehicleDocument_vehicleId_type_version_key" ON "VehicleDocument"("vehicleId", "type", "version");
CREATE UNIQUE INDEX "ProviderLink_companyId_provider_key" ON "ProviderLink"("companyId", "provider");
CREATE INDEX "SyncRun_companyId_provider_startedAt_idx" ON "SyncRun"("companyId", "provider", "startedAt");
CREATE UNIQUE INDEX "ProviderVehicle_companyId_provider_externalId_key" ON "ProviderVehicle"("companyId", "provider", "externalId");
CREATE UNIQUE INDEX "ProviderVehicle_companyId_provider_vehicleId_key" ON "ProviderVehicle"("companyId", "provider", "vehicleId");
CREATE UNIQUE INDEX "FuelTransaction_expenseId_key" ON "FuelTransaction"("expenseId");
CREATE INDEX "FuelTransaction_companyId_conflictState_idx" ON "FuelTransaction"("companyId", "conflictState");
CREATE INDEX "FuelTransaction_vehicleId_at_idx" ON "FuelTransaction"("vehicleId", "at");
CREATE INDEX "FuelTransaction_companyId_vehicleId_at_idx" ON "FuelTransaction"("companyId", "vehicleId", "at");
CREATE UNIQUE INDEX "FuelTransaction_companyId_provider_externalId_key" ON "FuelTransaction"("companyId", "provider", "externalId");
CREATE UNIQUE INDEX "VehiclePosition_companyId_provider_vehicleId_key" ON "VehiclePosition"("companyId", "provider", "vehicleId");
CREATE INDEX "User_companyId_active_idx" ON "User"("companyId", "active");
CREATE INDEX "User_roleId_idx" ON "User"("roleId");
CREATE INDEX "VehicleStatusLog_vehicleId_at_idx" ON "VehicleStatusLog"("vehicleId", "at");
CREATE INDEX "Downtime_vehicleId_startAt_idx" ON "Downtime"("vehicleId", "startAt");
CREATE INDEX "Contract_companyId_archived_endDate_idx" ON "Contract"("companyId", "archived", "endDate");
CREATE INDEX "ContractVehicle_vehicleId_idx" ON "ContractVehicle"("vehicleId");
CREATE INDEX "Custody_vehicleId_assignedAt_idx" ON "Custody"("vehicleId", "assignedAt");
CREATE INDEX "Custody_driverId_status_idx" ON "Custody"("driverId", "status");
CREATE INDEX "Custody_status_assignedAt_idx" ON "Custody"("status", "assignedAt");
CREATE INDEX "OdometerReading_vehicleId_at_idx" ON "OdometerReading"("vehicleId", "at");
CREATE INDEX "IssueEvent_issueId_at_idx" ON "IssueEvent"("issueId", "at");
CREATE INDEX "RepairEstimate_issueId_status_idx" ON "RepairEstimate"("issueId", "status");
CREATE INDEX "RepairEstimate_status_idx" ON "RepairEstimate"("status");
CREATE INDEX "ExpenseAllocation_vehicleId_idx" ON "ExpenseAllocation"("vehicleId");
CREATE INDEX "ExpenseRevision_expenseId_idx" ON "ExpenseRevision"("expenseId");
CREATE INDEX "Settlement_companyId_status_idx" ON "Settlement"("companyId", "status");
CREATE INDEX "Settlement_vehicleId_serviceStart_idx" ON "Settlement"("vehicleId", "serviceStart");
CREATE INDEX "OrderRow_companyId_committed_day_idx" ON "OrderRow"("companyId", "committed", "day");
CREATE INDEX "OrderRow_companyId_driverCode_day_idx" ON "OrderRow"("companyId", "driverCode", "day");
CREATE INDEX "OrderRow_importId_idx" ON "OrderRow"("importId");
CREATE INDEX "Notification_userId_readAt_idx" ON "Notification"("userId", "readAt");
CREATE INDEX "Notification_userId_createdAt_idx" ON "Notification"("userId", "createdAt");
CREATE INDEX "AuditLog_entity_entityId_idx" ON "AuditLog"("entity", "entityId");

-- ضمان على مستوى القاعدة: نسخة سارية واحدة لكل سيارة ونوع وثيقة، حتى مع رفعين متزامنين.
CREATE UNIQUE INDEX "ux_document_current" ON "VehicleDocument"("vehicleId","type") WHERE "isCurrent" = 1;

-- الأدوار الحالية: من كان يرى البلاغات (ومنها بلاغات الحوادث) يرى الحوادث، ومن يتابعها يتابعها. لا صلاحية جديدة لغيرهم.
UPDATE "Role" SET "permissions" = json_insert("permissions",'$[#]','accidents.view') WHERE "kind"='STAFF' AND "permissions" LIKE '%"issues.view"%' AND "permissions" NOT LIKE '%"accidents.view"%';
UPDATE "Role" SET "permissions" = json_insert("permissions",'$[#]','accidents.manage') WHERE "kind"='STAFF' AND "permissions" LIKE '%"issues.manage"%' AND "permissions" NOT LIKE '%"accidents.manage"%';
UPDATE "Role" SET "permissions" = json_insert("permissions",'$[#]','driver.accidents') WHERE "kind"='DRIVER' AND "permissions" LIKE '%"driver.issues"%' AND "permissions" NOT LIKE '%"driver.accidents"%';
-- الوثائق وحالة الربط: لدور «مسؤول التشغيل» الأساسي فقط. غيره يمنحه المالك من صفحة الأدوار.
UPDATE "Role" SET "permissions" = json_insert("permissions",'$[#]','documents.view','$[#]','documents.manage','$[#]','integrations.view') WHERE "kind"='STAFF' AND "key"='ops' AND "permissions" NOT LIKE '%"documents.view"%';
