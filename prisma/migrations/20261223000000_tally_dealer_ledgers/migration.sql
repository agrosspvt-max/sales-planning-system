-- CreateTable
CREATE TABLE "TallyLedgerJob" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "fromDate" TEXT NOT NULL,
    "throughDate" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'QUEUED',
    "claimRequestId" TEXT,
    "leaseHash" TEXT,
    "leaseExpiresAt" TIMESTAMP(3),
    "manifest" JSONB,
    "resultHash" TEXT,
    "summary" JSONB,
    "error" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "startedAt" TIMESTAMP(3),
    "completedAt" TIMESTAMP(3),

    CONSTRAINT "TallyLedgerJob_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyLedgerChunk" (
    "jobId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL,
    "hash" TEXT NOT NULL,
    "data" TEXT NOT NULL,

    CONSTRAINT "TallyLedgerChunk_pkey" PRIMARY KEY ("jobId","sequence")
);

-- CreateTable
CREATE TABLE "TallyLedgerMonth" (
    "id" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "monthKey" TEXT NOT NULL,
    "fromDate" TEXT NOT NULL,
    "throughDate" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "publishedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "company" JSONB NOT NULL,

    CONSTRAINT "TallyLedgerMonth_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyLedgerBalance" (
    "monthId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "opening" DECIMAL(16,2) NOT NULL,
    "closing" DECIMAL(16,2) NOT NULL,
    "address" JSONB NOT NULL,
    "phone" TEXT,

    CONSTRAINT "TallyLedgerBalance_pkey" PRIMARY KEY ("monthId","guid")
);

-- CreateTable
CREATE TABLE "TallyLedgerVoucher" (
    "id" TEXT NOT NULL,
    "monthId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "masterId" BIGINT NOT NULL,
    "date" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "typeName" TEXT NOT NULL,
    "narration" TEXT NOT NULL,
    "details" JSONB NOT NULL,

    CONSTRAINT "TallyLedgerVoucher_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TallyLedgerLine" (
    "voucherId" TEXT NOT NULL,
    "monthId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "particulars" TEXT NOT NULL,

    CONSTRAINT "TallyLedgerLine_pkey" PRIMARY KEY ("voucherId","guid")
);

-- CreateIndex
CREATE INDEX "TallyLedgerJob_connectionId_status_createdAt_idx" ON "TallyLedgerJob"("connectionId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "TallyLedgerJob_connectionId_monthKey_createdAt_idx" ON "TallyLedgerJob"("connectionId", "monthKey", "createdAt");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLedgerJob_connectionId_claimRequestId_key" ON "TallyLedgerJob"("connectionId", "claimRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLedgerMonth_connectionId_monthKey_key" ON "TallyLedgerMonth"("connectionId", "monthKey");

-- CreateIndex
CREATE INDEX "TallyLedgerBalance_nameKey_idx" ON "TallyLedgerBalance"("nameKey");

-- CreateIndex
CREATE INDEX "TallyLedgerBalance_guid_idx" ON "TallyLedgerBalance"("guid");

-- CreateIndex
CREATE UNIQUE INDEX "TallyLedgerVoucher_monthId_guid_key" ON "TallyLedgerVoucher"("monthId", "guid");

-- CreateIndex
CREATE INDEX "TallyLedgerLine_guid_monthId_date_idx" ON "TallyLedgerLine"("guid", "monthId", "date");

-- CreateIndex
CREATE INDEX "TallyLedgerLine_monthId_idx" ON "TallyLedgerLine"("monthId");

-- AddForeignKey
ALTER TABLE "TallyLedgerJob" ADD CONSTRAINT "TallyLedgerJob_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "TallyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerChunk" ADD CONSTRAINT "TallyLedgerChunk_jobId_fkey" FOREIGN KEY ("jobId") REFERENCES "TallyLedgerJob"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerMonth" ADD CONSTRAINT "TallyLedgerMonth_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "TallyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerBalance" ADD CONSTRAINT "TallyLedgerBalance_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "TallyLedgerMonth"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerVoucher" ADD CONSTRAINT "TallyLedgerVoucher_monthId_fkey" FOREIGN KEY ("monthId") REFERENCES "TallyLedgerMonth"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerLine" ADD CONSTRAINT "TallyLedgerLine_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "TallyLedgerVoucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;

