-- Week View: SR/CR credit notes by day (written with the monthly srCr total), and the Sales Officer's week Submit.
ALTER TABLE "RecoveryPlanDealer" ADD COLUMN "srCrDays" JSONB;

CREATE TABLE "RecoveryWeekSubmission" (
    "id" TEXT NOT NULL,
    "recoveryPlanId" TEXT NOT NULL,
    "weekNo" INTEGER NOT NULL,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "submittedById" TEXT NOT NULL,

    CONSTRAINT "RecoveryWeekSubmission_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "RecoveryWeekSubmission_recoveryPlanId_weekNo_key" ON "RecoveryWeekSubmission"("recoveryPlanId", "weekNo");
CREATE INDEX "RecoveryWeekSubmission_recoveryPlanId_idx" ON "RecoveryWeekSubmission"("recoveryPlanId");

ALTER TABLE "RecoveryWeekSubmission" ADD CONSTRAINT "RecoveryWeekSubmission_recoveryPlanId_fkey" FOREIGN KEY ("recoveryPlanId") REFERENCES "RecoveryPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;
