-- Dealers & Ledgers takes its transactions from the Daybook read and only the balances from a small read of its own.
-- Adds columns and tables only; nothing existing is changed or removed.

-- AlterTable
ALTER TABLE "TallyDaybookJob" ADD COLUMN     "ledgerOnly" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "TallyLedgerMonth" ADD COLUMN     "contentHash" TEXT,
ADD COLUMN     "source" TEXT NOT NULL DEFAULT 'LEDGER';

-- AlterTable
ALTER TABLE "TallyLedgerGate" ADD COLUMN     "company" JSONB;

-- CreateTable
CREATE TABLE "TallyLedgerAccount" (
    "connectionId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,
    "opening" DECIMAL(16,2) NOT NULL,
    "closing" DECIMAL(16,2),
    "asOf" TEXT NOT NULL,
    "observedAt" TIMESTAMP(3) NOT NULL,
    "recheck" BOOLEAN NOT NULL DEFAULT false,

    CONSTRAINT "TallyLedgerAccount_pkey" PRIMARY KEY ("connectionId","guid")
);

-- CreateTable
CREATE TABLE "TallyLedgerEntry" (
    "voucherId" TEXT NOT NULL,
    "ledgerKey" TEXT NOT NULL,
    "monthId" TEXT NOT NULL,
    "date" TEXT NOT NULL,
    "amount" DECIMAL(16,2) NOT NULL,
    "particulars" TEXT NOT NULL,

    CONSTRAINT "TallyLedgerEntry_pkey" PRIMARY KEY ("voucherId","ledgerKey")
);

-- CreateIndex
CREATE INDEX "TallyLedgerEntry_ledgerKey_monthId_idx" ON "TallyLedgerEntry"("ledgerKey", "monthId");

-- CreateIndex
CREATE INDEX "TallyLedgerEntry_monthId_idx" ON "TallyLedgerEntry"("monthId");

-- AddForeignKey
ALTER TABLE "TallyLedgerAccount" ADD CONSTRAINT "TallyLedgerAccount_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "TallyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerEntry" ADD CONSTRAINT "TallyLedgerEntry_voucherId_fkey" FOREIGN KEY ("voucherId") REFERENCES "TallyLedgerVoucher"("id") ON DELETE CASCADE ON UPDATE CASCADE;
