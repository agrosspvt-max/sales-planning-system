-- Admin cancellation of Manual (Calendar) tasks and Planning tasks. Additive only: no existing row changes.
ALTER TABLE "CalendarEntry" ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledById" TEXT,
  ADD COLUMN "cancelledByName" TEXT,
  ADD COLUMN "cancelReason" TEXT;

ALTER TABLE "PlanningTask" ADD COLUMN "cancelledAt" TIMESTAMP(3),
  ADD COLUMN "cancelledById" TEXT,
  ADD COLUMN "cancelledByName" TEXT,
  ADD COLUMN "cancelReason" TEXT;
