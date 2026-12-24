import "server-only";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/** A Daybook screen opened on the copy before the latest one can still finish what it was doing. */
const DAYBOOK_GRACE = 2 * 60 * 60_000;
/** Finished reads keep their details this long; the latest of each kind keeps them for good. */
const KEEP_DETAILS = 30 * 24 * 60 * 60_000;
/** Few per run: copies saved before this existed are worked off over the following days. */
const DAYBOOK_BATCH = 20;
const RECORD_BATCH = 100;
/** Stored size, read without opening the value itself. A record cut down to its totals is far below it. */
const LARGE = 2048;

/** The totals of a read without its lists: what was read, not every voucher in it. */
const totalsOnly = (column: Prisma.Sql) => Prisma.sql`(
  SELECT COALESCE(jsonb_object_agg(f.key, f.value), '{}'::jsonb) || '{"trimmed": true}'::jsonb
  FROM jsonb_each(CASE WHEN jsonb_typeof(${column}) = 'object' THEN ${column} ELSE '{}'::jsonb END) f
  WHERE jsonb_typeof(f.value) IN ('string', 'number', 'boolean') AND length(f.value::text) <= 100
)`;

/**
 * Drops the details of sync records that nothing shows any more. The records themselves stay, and so does
 * every detail of the latest successful read of each month, however old it is: the bills, products and
 * receipts of a past month are read from there.
 */
export async function trimSyncCopies(now = new Date()) {
  // The columns hold UTC without a zone: compared as such, whatever zone the database session is in.
  const utc = (time: number) => Prisma.sql`${new Date(time).toISOString()}::timestamp`;
  const replaced = utc(+now - DAYBOOK_GRACE);
  const old = utc(+now - KEEP_DETAILS);
  const daybook = await prisma.$executeRaw`
    UPDATE "TallyDaybookJob" t SET "summary" = ${totalsOnly(Prisma.sql`t."summary"`)}
    WHERE t."id" IN (
      SELECT j."id" FROM "TallyDaybookJob" j
      WHERE j."status" = 'SUCCEEDED' AND j."completedAt" < ${replaced} AND pg_column_size(j."summary") > ${LARGE}
        AND EXISTS (
          SELECT 1 FROM "TallyDaybookJob" n
          WHERE n."connectionId" = j."connectionId" AND n."monthKey" = j."monthKey" AND n."status" = 'SUCCEEDED'
            AND n."completedAt" < ${replaced} AND (n."completedAt", n."id") > (j."completedAt", j."id"))
      ORDER BY j."completedAt", j."id" LIMIT ${DAYBOOK_BATCH} FOR UPDATE SKIP LOCKED)`;
  // What a failed Daybook read reported; the latest read of a month is what its status shows.
  const failedDaybook = await prisma.$executeRaw`
    UPDATE "TallyDaybookJob" t SET "summary" = ${totalsOnly(Prisma.sql`t."summary"`)}
    WHERE t."id" IN (
      SELECT j."id" FROM "TallyDaybookJob" j
      WHERE j."status" = 'FAILED' AND j."createdAt" < ${old} AND pg_column_size(j."summary") > ${LARGE}
        AND EXISTS (
          SELECT 1 FROM "TallyDaybookJob" n
          WHERE n."connectionId" = j."connectionId" AND n."monthKey" = j."monthKey" AND NOT n."ledgerOnly"
            AND n."createdAt" > j."createdAt")
      ORDER BY j."createdAt", j."id" LIMIT ${RECORD_BATCH} FOR UPDATE SKIP LOCKED)`;
  const sales = await prisma.$executeRaw`
    UPDATE "TallySalesJob" t SET "summary" = ${totalsOnly(Prisma.sql`t."summary"`)}
    WHERE t."id" IN (
      SELECT j."id" FROM "TallySalesJob" j
      WHERE j."status" IN ('SUCCEEDED', 'FAILED') AND j."createdAt" < ${old} AND pg_column_size(j."summary") > ${LARGE}
        AND EXISTS (
          SELECT 1 FROM "TallySalesJob" n
          WHERE n."connectionId" = j."connectionId" AND n."monthKey" = j."monthKey" AND n."status" = 'SUCCEEDED'
            AND n."createdAt" > j."createdAt")
      ORDER BY j."createdAt", j."id" LIMIT ${RECORD_BATCH} FOR UPDATE SKIP LOCKED)`;
  const outstanding = await prisma.$executeRaw`
    UPDATE "TallySyncJob" t SET "scope" = ${totalsOnly(Prisma.sql`t."scope"`)},
      "summary" = CASE WHEN t."summary" IS NULL THEN NULL ELSE ${totalsOnly(Prisma.sql`t."summary"`)} END
    WHERE t."id" IN (
      SELECT j."id" FROM "TallySyncJob" j
      WHERE j."status" IN ('COMPLETE', 'FAILED') AND j."createdAt" < ${old}
        AND pg_column_size(j."scope") + COALESCE(pg_column_size(j."summary"), 0) > ${LARGE}
        AND EXISTS (
          SELECT 1 FROM "TallySyncJob" n
          WHERE n."connectionId" = j."connectionId" AND n."status" = 'COMPLETE' AND n."createdAt" > j."createdAt")
      ORDER BY j."createdAt", j."id" LIMIT ${RECORD_BATCH} FOR UPDATE SKIP LOCKED)`;
  return { daybook, failedDaybook, sales, outstanding };
}

/** Runs once a read is saved and answered. Housekeeping only: it can never fail or undo that read. */
export async function trimSyncCopiesQuietly() {
  try {
    await trimSyncCopies();
  } catch (error) {
    console.warn("[tally] old sync details not trimmed", (error as Error).message.slice(0, 300));
  }
}
