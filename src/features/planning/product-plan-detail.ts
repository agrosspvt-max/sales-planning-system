import type { DealerProductFinancialRow } from "./group-dealer-summary";

/**
 * Product Plan summary payload: per-dealer totals for the credit-note summary instead of one row per
 * dealer and product. Rows stay split by NBV % and NBV-pending state, so category filtering and the
 * reconciliation in `summarizeTerritoryDealers` / `productCreditSummary` see the same figures. Dealer
 * order follows each dealer's first row, as before.
 */
export function dealerCreditTotals(rows: readonly DealerProductFinancialRow[]): DealerProductFinancialRow[] {
  const totals = new Map<string, DealerProductFinancialRow>();
  for (const row of rows) {
    const key = `${row.dealerId}\u0000${row.nbvPercent}\u0000${row.nbvPending ? 1 : 0}`;
    let total = totals.get(key);
    if (!total) {
      total = {
        dealerId: row.dealerId, name: row.name, productId: "", productName: "", nbvPercent: row.nbvPercent,
        planAmount: 0, planNbv: 0, actualQty: 0, actualAmount: 0, actualNbv: 0,
        ...(row.nbvPending ? { nbvPending: true } : {}),
      };
      totals.set(key, total);
    }
    total.planAmount += row.planAmount;
    total.planNbv += row.planNbv;
    total.actualAmount += row.actualAmount;
    total.actualNbv += row.actualNbv;
  }
  return [...totals.values()];
}

/** Product Plan request detail level, from the query string. Anything else means the full report. */
export function readProductPlanDetail(q: URLSearchParams): { detail?: "summary" | "dealers"; productId?: string } {
  const productId = q.get("productId")?.trim();
  if (productId) return { detail: "dealers", productId };
  return q.get("detail") === "summary" ? { detail: "summary" } : {};
}
