-- CreateTable
CREATE TABLE "PlanningTask" (
    "id" TEXT NOT NULL,
    "officerId" TEXT NOT NULL,
    "planType" TEXT NOT NULL,
    "planKey" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "periodLabel" TEXT NOT NULL,
    "taskDate" DATE NOT NULL,
    "originalDate" DATE NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'OPEN',
    "rescheduleCount" INTEGER NOT NULL DEFAULT 0,
    "rescheduleHistory" JSONB NOT NULL DEFAULT '[]',
    "maxRescheduleDays" INTEGER NOT NULL,
    "maxReschedules" INTEGER NOT NULL,
    "completedAt" TIMESTAMP(3),
    "completedBy" TEXT,
    "abandonedAt" TIMESTAMP(3),
    "abandonedById" TEXT,
    "abandonedByName" TEXT,
    "abandonReason" TEXT,
    "createdById" TEXT NOT NULL,
    "createdByName" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlanningTask_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "PlanningTask_officerId_status_taskDate_idx" ON "PlanningTask"("officerId", "status", "taskDate");

-- CreateIndex
CREATE INDEX "PlanningTask_officerId_planKey_idx" ON "PlanningTask"("officerId", "planKey");

-- CreateIndex
CREATE INDEX "PlanningTask_status_idx" ON "PlanningTask"("status");

-- AddForeignKey
ALTER TABLE "PlanningTask" ADD CONSTRAINT "PlanningTask_officerId_fkey" FOREIGN KEY ("officerId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
