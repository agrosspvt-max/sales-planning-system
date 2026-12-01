import "server-only";
import { z } from "zod";
import { SALES_DISABLED_MESSAGE, salesSyncEnabled } from "@/features/tally/rollout";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { loadProductResolver } from "@/lib/product-resolver";
import { salesPartyNames } from "@/features/tally/sales-party-names";
import { salesProductReview, pendingSalesProductId } from "@/features/tally/sales-product-review";
import { cleanProductName } from "@/features/sales-upload/parser";
import { type GroupPlanFilter } from "./group-plan.server";
import { getGroupReport } from "./group-report.server";
import type { DealerSalesBills } from "./dealer-sales-bills";
import { dealerSalesBreakdown } from "./dealer-sales-breakdown";
import { recordedCreditAmount } from "./dealer-credit-adjustments";
import { isExcludedSalesProduct } from "@/lib/sales-reporting-products";
import { dealerBillFinancials } from "./dealer-bill-presentation";

const reviewSummary = z.object({ held: z.array(z.object({ dealerId: z.string() })).optional() });
const ledgerEntriesSchema = z.array(z.object({ name: z.string(), amount: z.string().regex(/^-?\d+\.\d{2}$/) }));
function savedLedgerEntries(raw: unknown) {
  const parsed = ledgerEntriesSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

export async function getDealerSalesBills(
  ctx: AuthContext,
  groupId: string,
  seasonId: string,
  dealerId: string,
  filter: GroupPlanFilter,
): Promise<DealerSalesBills> {
  // Bills exist only for Tally Sales months; uploads carry no bills.
  if (!salesSyncEnabled()) throw new ApiError(404, SALES_DISABLED_MESSAGE);
  if (!dealerId || dealerId.length > 128) throw new ApiError(422, "A valid dealer is required");
  // This enforces role/group/current ownership AND the actual report's monthly approval filters.
  const report = await getGroupReport(
    ctx,
    groupId,
    seasonId,
    { ...filter, groupBy: "dealer" },
    dealerId,
  );
  const scope = report.dealerBillScope ?? [];
  const expected = (report.dealerProducts ?? []).filter((row) => row.dealerId === dealerId);
  if (!scope.length)
    return {
      bills: [],
      heldMonths: [],
      productBreakdown: dealerSalesBreakdown([], expected, [], false),
      breakdownAvailable: false,
    };
  const snapshots = await prisma.tallySalesSnapshot.findMany({
    where: { id: { in: scope.map((s) => s.snapshotId) } },
    orderBy: [{ observedAt: "desc" }, { id: "desc" }],
    select: { id: true, monthKey: true, summary: true },
  });
  const [dealers, aliases, resolver] = await Promise.all([
    prisma.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
    prisma.dealerAlias.findMany({ select: { tallyName: true, systemDealerId: true } }),
    loadProductResolver(),
  ]);
  const names = salesPartyNames(dealers, aliases, true)
    .filter((entry) => entry.dealerIds.length === 1 && entry.dealerIds[0] === dealerId)
    .map((entry) => entry.name);
  const heldMonths = snapshots
    .filter((snapshot) => {
      const review = reviewSummary.safeParse(snapshot.summary);
      return review.success && review.data.held?.some((row) => row.dealerId === dealerId);
    })
    .map((snapshot) => snapshot.monthKey);
  const vouchers = names.length
    ? await prisma.tallySalesVoucher.findMany({
        where: { snapshotId: { in: scope.map((s) => s.snapshotId) }, partyName: { in: names } },
        orderBy: [{ billDate: "desc" }, { billNumber: "asc" }, { guid: "asc" }],
        select: {
          id: true,
          snapshotId: true,
          guid: true,
          billDate: true,
          billNumber: true,
          typeName: true,
          family: true,
          cancelled: true,
          optional: true,
          partyName: true,
          ledgerEntries: true,
          items: {
            orderBy: { lineNo: "asc" },
            select: { lineNo: true, stockItemName: true, quantity: true, amount: true, unit: true },
          },
        },
      })
    : [];
  const reviews = new Map(snapshots.map(snapshot => [snapshot.id, salesProductReview(snapshot.summary)]));
  const snapshotRank = new Map(snapshots.map((snapshot, index) => [snapshot.id, index]));
  const seenGuids = new Set<string>();
  const latestVouchers = [...vouchers].sort((a,b) => snapshotRank.get(a.snapshotId)! - snapshotRank.get(b.snapshotId)!).filter(voucher => {
    const key = voucher.guid.toLowerCase();
    if (seenGuids.has(key)) return false;
    seenGuids.add(key); return true;
  });
  const bills = latestVouchers.map((v) => ({
    id: v.id,
    guid: v.guid,
    date: v.billDate,
    number: v.billNumber,
    type: v.typeName,
    family: v.family,
    cancelled: v.cancelled,
    optional: v.optional,
    ledgerEntries: savedLedgerEntries(v.ledgerEntries),
    ...dealerBillFinancials(v.partyName, savedLedgerEntries(v.ledgerEntries)),
    unallocatedAmount:
      v.family === "Credit Note" && !v.items.length
        ? recordedCreditAmount(v.partyName, v.ledgerEntries)
        : undefined,
    items: v.items.map((item) => {
      const review = reviews.get(v.snapshotId);
      const pending = review?.pendingProducts.find(row => row.dealerId === dealerId && row.productId === pendingSalesProductId(item.stockItemName));
      const original = resolver.resolveProductUnique(cleanProductName(item.stockItemName), { fuzzy: !review });
      const excludedFromTotals = isExcludedSalesProduct(cleanProductName(item.stockItemName)) || !!original && isExcludedSalesProduct(original.name);
      return {
        lineNo: item.lineNo,
        productName: item.stockItemName,
        productId: excludedFromTotals ? null : pending?.productId ?? original?.id ?? null,
        reviewNotice: excludedFromTotals ? undefined : pending?.notice,
        ...(excludedFromTotals ? { excludedFromTotals: true } : {}),
        quantity: Number(item.quantity),
        amount: Number(item.amount),
        unit: item.unit,
      };
    }),
  }));
  return {
    heldMonths,
    bills,
    breakdownAvailable: !heldMonths.length && !report.dealerBillHistoryIncomplete,
    productBreakdown: dealerSalesBreakdown(
      bills,
      expected,
      heldMonths,
      !report.dealerBillHistoryIncomplete,
    ),
  };
}
