-- Week View: per-dealer, per-week "No Plan" tick (Week Submit needs a plan or No Plan for every dealer).
ALTER TABLE "RecoveryWeekPlan" ADD COLUMN "noPlan" BOOLEAN NOT NULL DEFAULT false;
