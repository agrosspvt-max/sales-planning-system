/** Product Plan summary payload (pure): per-dealer totals must give the same credit summary as product rows. */
import assert from "node:assert/strict";
import { dealerCreditTotals, readProductPlanDetail } from "./product-plan-detail";
import { productCreditSummary } from "./product-credit-summary";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
import type { DealerCreditRecord } from "./dealer-credit-adjustments";
import type { Category } from "@/lib/product-category";

const row = (over: Partial<DealerProductFinancialRow>): DealerProductFinancialRow => ({
  dealerId: "d1", name: "Dealer One", productId: "p1", productName: "P1", nbvPercent: 0.2,
  planAmount: 0, planNbv: 0, actualQty: 1, actualAmount: 100, actualNbv: 20, seasonQty: 5, seasonAmount: 500, ...over,
});
const rows = [
  row({}),
  row({ productId: "p2", productName: "P2", actualAmount: 50.1, actualNbv: 10.02 }),
  row({ productId: "p3", nbvPercent: 0.35, actualAmount: 200, actualNbv: 70 }),
  row({ productId: "p4", nbvPending: true, actualAmount: 30, actualNbv: 0 }),
  row({ dealerId: "d2", name: "Dealer Two", productId: "p1", actualAmount: 0.3, actualNbv: 0.06 }),
  row({ dealerId: "d1", productId: "p5", planAmount: 400, planNbv: 80, actualAmount: 0, actualNbv: 0 }),
];
const totals = dealerCreditTotals(rows);
assert.equal(totals.length, 4, "one row per dealer, NBV % and pending state");
assert.deepEqual(totals.map(t => t.dealerId), ["d1", "d1", "d1", "d2"], "dealers keep their first-row order");
assert.ok(totals.every(t => t.productId === "" && t.seasonQty === undefined), "no product detail is sent");
const d1 = totals.find(t => t.dealerId === "d1" && t.nbvPercent === 0.2 && !t.nbvPending)!;
assert.equal(d1.actualAmount, 150.1);
assert.equal(d1.planAmount, 400);

const categories: Category[] = [
  { id: "low", name: "Low", nbvPercent: 0.2, notation: null, color: null },
  { id: "high", name: "High", nbvPercent: 0.35, notation: null, color: null },
];
const credits: DealerCreditRecord[] = [
  { dealerId: "d1", name: "Dealer One", notes: [], unavailable: false },
  { dealerId: "d3", name: "Credit Only", notes: [], unavailable: true },
];
const sales = rows.reduce((sum, r) => sum + r.actualAmount, 0), nbv = rows.reduce((sum, r) => sum + r.actualNbv, 0);
for (const filter of ["", "low", "high"]) {
  const full = productCreditSummary(sales, nbv, rows, credits, filter, categories);
  if (filter) assert.ok(full.dealers.length > 0, `category ${filter} matches some rows`);
  const light = productCreditSummary(sales, nbv, totals, credits, filter, categories);
  const strip = (summary: typeof full) => ({ ...summary, dealers: summary.dealers.map(({ products, ...dealer }) => ({ ...dealer, products: products.length > 0, pending: products.some(p => p.nbvPending) })) });
  const close = (a: unknown, b: unknown) => assert.deepEqual(JSON.parse(JSON.stringify(a, (_k, v) => typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)),
    JSON.parse(JSON.stringify(b, (_k, v) => typeof v === "number" ? Math.round(v * 1e6) / 1e6 : v)));
  close(strip(light), strip(full));
}

assert.deepEqual(readProductPlanDetail(new URLSearchParams("detail=summary")), { detail: "summary" });
assert.deepEqual(readProductPlanDetail(new URLSearchParams("detail=summary&productId=p1")), { detail: "dealers", productId: "p1" });
assert.deepEqual(readProductPlanDetail(new URLSearchParams("detail=other")), {});
console.log("product-plan-detail: ok");
