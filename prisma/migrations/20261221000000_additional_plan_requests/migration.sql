-- CreateTable
CREATE TABLE "AdditionalRequest" (
    "seasonPlanId" TEXT NOT NULL,
    "dealerType" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "seasonMonthId" TEXT,
    "monthName" TEXT,
    "approvedFrom" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "AdditionalRequest_pkey" PRIMARY KEY ("seasonPlanId")
);

-- CreateIndex
CREATE INDEX "AdditionalRequest_seasonMonthId_idx" ON "AdditionalRequest"("seasonMonthId");

-- AddForeignKey
ALTER TABLE "AdditionalRequest" ADD CONSTRAINT "AdditionalRequest_seasonPlanId_fkey" FOREIGN KEY ("seasonPlanId") REFERENCES "SeasonPlan"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AdditionalRequest" ADD CONSTRAINT "AdditionalRequest_seasonMonthId_fkey" FOREIGN KEY ("seasonMonthId") REFERENCES "SeasonMonth"("id") ON DELETE SET NULL ON UPDATE CASCADE;
