/**
 * The ledger's transactions come from the Daybook: one Tally read serves both. This file keeps the full
 * voucher entries a Daybook capture brings along, beside (never inside) what Recovery uses.
 */
import "server-only";
import { createHash } from "node:crypto";
import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { salesPeriod } from "@/features/tally/sales";
import { ledgerEntries, validateLedgerVouchers } from "./capture";
import { booksYear } from "@/features/tally/company-year";
import { monthsToTryAgain, nextClosedMonth } from "./schedule";
import { monthsBetween } from "./statement";

type Tx = Prisma.TransactionClient;
export const DAYBOOK_SOURCE = "DAYBOOK";
/** A closed month is read at most this often after an attempt, successful or not. */
const RETRY = 60 * 60_000;
/** Between two closed months read for the ledger, asked for or not, so people can work in Tally meanwhile. */
const REST = 2 * 60_000;

export interface DaybookLedgerRead {
  jobId: string;
  connectionId: string;
  anchorGuid: string;
  monthKey: string;
  fromDate: string;
  throughDate: string;
  observedAt: string;
  ledger: unknown;
}

const batches = <T,>(rows: T[]) =>
  Array.from({ length: Math.ceil(rows.length / 1000) }, (_, i) => rows.slice(i * 1000, (i + 1) * 1000));

/** Replaces the month's entries in one step. Readers see the old month or the new one, never a mixture. */
export async function publishDaybookLedger(read: DaybookLedgerRead) {
  const vouchers = validateLedgerVouchers(read.ledger, read);
  const entries = ledgerEntries(vouchers);
  const posted = new Set(entries.map((e) => e.voucherGuid));
  const kept = vouchers.filter((v) => posted.has(v.guid)).sort((a, b) => a.guid.localeCompare(b.guid));
  const contentHash = createHash("sha256").update(JSON.stringify(kept)).digest("hex");
  const observedAt = new Date(read.observedAt);
  const { connectionId, monthKey, jobId: monthId } = read;
  const where = { connectionId_monthKey: { connectionId, monthKey } };
  await prisma.$transaction(
    async (db) => {
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`daybook-ledger:${connectionId}:${monthKey}`}))`;
      const current = await db.tallyLedgerMonth.findUnique({ where, select: { source: true, observedAt: true, contentHash: true } });
      const ours = current?.source === DAYBOOK_SOURCE;
      if (ours && current.observedAt >= observedAt) return;
      if (ours && current.contentHash === contentHash) {
        await db.tallyLedgerMonth.update({ where, data: { observedAt, throughDate: read.throughDate, publishedAt: new Date() } });
      } else {
        await db.tallyLedgerMonth.deleteMany({ where: { connectionId, monthKey } });
        await db.tallyLedgerMonth.create({
          data: { id: monthId, connectionId, monthKey, fromDate: read.fromDate, throughDate: read.throughDate, observedAt, company: {}, source: DAYBOOK_SOURCE, contentHash },
        });
        for (const part of batches(kept))
          await db.tallyLedgerVoucher.createMany({
            data: part.map((v) => ({
              id: `${monthId}:${v.guid}`,
              monthId,
              guid: v.guid,
              masterId: BigInt(v.masterId),
              date: v.date,
              number: v.voucherNumber,
              typeName: v.voucherType,
              narration: v.narration,
              details: { partyName: v.partyName, complete: v.complete, entries: v.entries, items: v.items },
            })),
          });
        for (const part of batches(entries))
          await db.tallyLedgerEntry.createMany({
            data: part.map(({ voucherGuid, ...e }) => ({ voucherId: `${monthId}:${voucherGuid}`, monthId, ...e })),
          });
      }
      await flagMismatches(db, connectionId);
    },
    { timeout: 25_000, maxWait: 5_000 },
  );
}

/** Marks the ledgers whose opening plus transactions is not Tally's closing, once every month needed is there. */
export async function flagMismatches(db: Tx, connectionId: string) {
  const year = booksYear();
  const { _max } = await db.tallyLedgerAccount.aggregate({ where: { connectionId }, _max: { asOf: true } });
  if (!_max.asOf) return;
  const months = await db.tallyLedgerMonth.findMany({
    where: { connectionId, source: DAYBOOK_SOURCE, monthKey: { gte: year.from.slice(0, 7) } },
    select: { id: true, monthKey: true },
  });
  const have = new Set(months.map((m) => m.monthKey));
  if (monthsBetween(year.from, _max.asOf).some((m) => !have.has(m))) return;
  await db.$executeRaw`
    UPDATE "TallyLedgerAccount" a SET "recheck" = x.differs
    FROM (
      SELECT b."guid", b."closing" IS NOT NULL AND b."opening" + COALESCE((
        SELECT SUM(e."amount") FROM "TallyLedgerEntry" e
        WHERE e."ledgerKey" = lower(btrim(b."name")) AND e."monthId" IN (${Prisma.join(months.map((m) => m.id))}) AND e."date" <= b."asOf"
      ), 0) <> b."closing" AS differs
      FROM "TallyLedgerAccount" b WHERE b."connectionId" = ${connectionId}
    ) x
    WHERE a."connectionId" = ${connectionId} AND a."guid" = x."guid" AND a."recheck" <> x.differs`;
}

/** Whether a closed month was read for the ledger only a moment ago. */
export async function closedMonthResting(db: Tx, connectionId: string, now: Date) {
  return !!(await db.tallyDaybookJob.findFirst({
    where: { connectionId, ledgerOnly: true, completedAt: { gt: new Date(+now - REST) } },
    select: { id: true },
  }));
}

/** A read of a closed month for the ledger alone, when the Daybook has nothing else to do. */
export async function nextLedgerDaybookJob(db: Tx, connectionId: string, today: string, now: Date) {
  // Two days: a failure of the last day, and whatever it was itself another try of.
  const jobs = await db.tallyDaybookJob.findMany({
    where: { connectionId, ledgerOnly: true, createdAt: { gt: new Date(+now - 48 * 60 * 60_000) } },
    orderBy: { createdAt: "desc" },
    select: { monthKey: true, status: true, createdAt: true, completedAt: true },
  });
  const saved = await db.tallyLedgerMonth.findMany({
    where: { connectionId, source: DAYBOOK_SOURCE },
    select: { monthKey: true, throughDate: true, observedAt: true },
  });
  const recent = new Set(jobs.filter((j) => +now - +j.createdAt < RETRY).map((j) => j.monthKey));
  const month = nextClosedMonth(today, now, saved, recent, monthsToTryAgain(now, saved, jobs));
  return month ? db.tallyDaybookJob.create({ data: { connectionId, ledgerOnly: true, ...salesPeriod(month, today) } }) : null;
}
