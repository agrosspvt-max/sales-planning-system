import "server-only";
import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import type { ReceiptPoint } from "./last-payment";
import { combineDaybookPaymentPoints, loadDaybookPaymentCoverage } from "./tally-daybook-payments.server";
import { monthIsoBounds, receiptsByBusinessWeek } from "./weekly-receipts";

type HistoryClient = Pick<Prisma.TransactionClient, "dealer" | "tallyDaybookDealerMonth">;

/**
 * Recovery Week View "This Week's Recovery": each dealer's individual receipts dated inside the plan's
 * calendar month, summed per business week. Same receipt sources as the Last Payment popup: the permanent
 * receipt ledger, with months verified by the Tally Daybook sync owning their dates (one total per day).
 */
export async function recoveryReceiptsByWeek(dealerIds: string[], year: number, month0: number, db: HistoryClient = prisma) {
  const out = new Map<string, Record<number, number>>();
  if (!dealerIds.length) return out;
  const { start, end } = monthIsoBounds(year, month0);
  const [ledger, coverage] = await Promise.all([
    db.dealer.findMany({
      where: { id: { in: dealerIds } },
      select: {
        id: true,
        paymentReceipts: {
          where: { receiptDate: { gte: new Date(`${start}T00:00:00.000Z`), lte: new Date(`${end}T00:00:00.000Z`) }, amount: { gt: 0 }, sourceKind: { in: ["REGULAR", "HISTORICAL"] } },
          select: { receiptDate: true, amount: true },
        },
      },
    }),
    loadDaybookPaymentCoverage(db, dealerIds, end),
  ]);
  for (const dealer of ledger) {
    const points: ReceiptPoint[] = dealer.paymentReceipts.map((receipt) => ({ date: receipt.receiptDate.toISOString().slice(0, 10), amount: Number(receipt.amount) }));
    const months = coverage.get(dealer.id);
    out.set(dealer.id, receiptsByBusinessWeek(months ? combineDaybookPaymentPoints(months, points) : points, year, month0));
  }
  return out;
}
