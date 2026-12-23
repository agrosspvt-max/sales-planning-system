-- CreateTable
CREATE TABLE "TallyLedgerName" (
    "connectionId" TEXT NOT NULL,
    "guid" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "nameKey" TEXT NOT NULL,

    CONSTRAINT "TallyLedgerName_pkey" PRIMARY KEY ("connectionId","guid","name")
);

-- CreateTable
CREATE TABLE "TallyLedgerGate" (
    "connectionId" TEXT NOT NULL,
    "requestWindowAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "requestCount" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "TallyLedgerGate_pkey" PRIMARY KEY ("connectionId")
);

-- CreateIndex
CREATE INDEX "TallyLedgerName_connectionId_nameKey_idx" ON "TallyLedgerName"("connectionId", "nameKey");

-- AddForeignKey
ALTER TABLE "TallyLedgerName" ADD CONSTRAINT "TallyLedgerName_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "TallyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "TallyLedgerGate" ADD CONSTRAINT "TallyLedgerGate_connectionId_fkey" FOREIGN KEY ("connectionId") REFERENCES "TallyConnection"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Keep the names already captured (nothing to copy on a first installation).
INSERT INTO "TallyLedgerName" ("connectionId", "guid", "name", "nameKey")
SELECT DISTINCT m."connectionId", b."guid", b."name", b."nameKey"
FROM "TallyLedgerBalance" b JOIN "TallyLedgerMonth" m ON m."id" = b."monthId";
