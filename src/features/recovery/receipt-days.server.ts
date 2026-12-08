import "server-only";
import { prisma } from "@/lib/prisma";
import { loadPublishedReceiptMonths } from "./quality-sources.server";

/** Dated receipt totals for reporting. A verified Tally period replaces Excel receipts for the same dates. */
export async function loadRecoveryReceiptDays(dealerIds: string[], from: string, through: string) {
  const out = new Map<string, { date: string; amount: number }[]>();
  const verifiedMonths = new Set<string>();
  if (!dealerIds.length || from > through) return { byDealer: out, verifiedMonths };
  const [rows, coverage] = await Promise.all([
    prisma.dealerPaymentReceipt.groupBy({
      by: ["dealerId", "receiptDate"],
      where: {
        dealerId: { in: dealerIds },
        receiptDate: { gte: new Date(from), lte: new Date(through) },
        sourceKind: { in: ["REGULAR", "HISTORICAL"] },
        amount: { gt: 0 },
      },
      _sum: { amount: true },
    }),
    loadPublishedReceiptMonths(dealerIds, through, from),
  ]);
  for (const row of rows) {
    const points = out.get(row.dealerId) ?? [];
    points.push({ date: row.receiptDate.toISOString().slice(0, 10), amount: Number(row._sum.amount) });
    out.set(row.dealerId, points);
  }
  for (const month of coverage) {
    verifiedMonths.add(`${month.dealerId}:${month.monthKey}`);
    const imported = (out.get(month.dealerId) ?? []).filter((point) =>
      !point.date.startsWith(month.monthKey) || point.date > month.throughDate);
    const published = Object.entries(month.receiptDays)
      .filter(([date]) => date >= from && date <= through && date <= month.throughDate)
      .map(([date, amount]) => ({ date, amount: Number(amount) }));
    out.set(month.dealerId, [...imported, ...published]);
  }
  return { byDealer: out, verifiedMonths };
}
