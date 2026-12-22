import assert from "node:assert/strict";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";
import { planSourceTestDb } from "./plan-source-test-db";
import { computePlanSplits } from "./product-plan-views";

// Territory Plan actuals from the uploaded Sales Register months (no Tally).
// July is uploaded into the new month store; August was uploaded before it existed (MonthlyEntry only).
const O1 = "officer-1", A = "dealer-planned", B = "dealer-without-plan", X = "product-x", Y = "product-y";
const product = (id: string) => ({ name: id === X ? "XENON" : "YARROW", technicalName: null, rate: 10, nbvPercent: 50 });
const line = (productId: string, target: number, entries: { seasonMonthId: string; saleQty: number; saleValue: number }[]) => ({
  productId, inputMode: "TOTAL_QUANTITY", inputValue: target, rateSnapshot: 10, nbvPercentSnapshot: 50, packs: [],
  product: product(productId),
  monthlyEntries: entries.map((entry) => ({ ...entry, planQty: 0, planValue: 0 })),
});
const planDealers = [{
  seasonPlanId: "plan-1",
  dealer: { id: A, name: "Planned Dealer", isActive: true, status: "ACTIVE" },
  lines: [
    line(X, 100, [{ seasonMonthId: "jul", saleQty: 5, saleValue: 50 }, { seasonMonthId: "aug", saleQty: 7, saleValue: 70 }]),
    // AUTO ADDED by an earlier upload: no seasonal target.
    { ...line(Y, 0, [{ seasonMonthId: "jul", saleQty: 2, saleValue: 30 }]), isAutoAdded: true },
  ],
}];
const actual = (dealerId: string, productId: string, quantity: number, amount: number) => ({
  dealerId, productId, quantity, amount,
  dealer: { id: dealerId, name: dealerId === A ? "Planned Dealer" : "Dealer Without Plan" },
  product: product(productId),
});
const officerQueries: Record<string, unknown>[] = [];
function fakePrisma(uploads: unknown[], tally: { snapshots: unknown[] } = { snapshots: [] }) {
  return {
    userGroup: { findUnique: async () => ({ name: "CG" }) },
    season: { findUnique: async () => ({ name: "Kharif", year: 2026, seasonalMode: "TOTAL_QUANTITY", monthlyMode: "TOTAL_QUANTITY",
      months: [
        { id: "jul", name: "July", order: 1, calendarMonth: 7, calendarYear: 2026 },
        { id: "aug", name: "August", order: 2, calendarMonth: 8, calendarYear: 2026 },
      ] }) },
    packSize: { findMany: async () => [] },
    user: { findMany: async ({ where }: { where: Record<string, unknown> }) => { officerQueries.push(where); return [{ id: O1, name: "Officer One" }]; } },
    seasonPlan: { findMany: async () => [{ id: "plan-1", officerId: O1, version: 1, status: "APPROVED", isActiveVersion: true }] },
    // July has an approved monthly plan; August has none.
    monthlyPlan: { findMany: async () => [{ seasonPlanId: "plan-1", seasonMonthId: "jul", status: "APPROVED" }] },
    planDealer: { findMany: async () => structuredClone(planDealers) },
    salesUploadMonth: { findMany: async () => structuredClone(uploads) },
    // Tally Sales: the first read returns the month snapshots with actuals, the version check only id/jobId.
    tallySalesSnapshot: { findMany: async (args: { select?: { actuals?: unknown } }) =>
      structuredClone(args.select?.actuals ? tally.snapshots : (tally.snapshots as { id: string; jobId: string }[]).map(({ id, jobId }) => ({ id, jobId }))) },
    tallySalesVoucher: { groupBy: async () => [], findMany: async () => [] },
    dealer: { findMany: async () => [{ id: A, name: "Planned Dealer" }, { id: B, name: "Dealer Without Plan" }] },
    dealerAlias: { findMany: async () => [] },
  };
}
const july = { monthKey: "2026-07", complete: true, coveredDealerIds: [], actuals: [actual(A, X, 10, 100), actual(A, Y, 2, 30), actual(B, X, 4, 40)] };

function service(uploads: unknown[], tally?: { snapshots: unknown[] }) {
  return testLoader({
    "@/lib/prisma": { prisma: planSourceTestDb(fakePrisma(uploads, tally), { assignments: [[A, O1], [B, O1]] }) },
    "@/features/tally/rollout": { salesSyncEnabled: () => !!tally },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/scope": { getCurrentOwnerByDealer: async (ids: string[]) => new Map(ids.map((id) => [id, O1])) },
    "@/features/users/catalogue.server": { clearanceMapForGroup: async () => new Map() },
    "@/features/products/merge.server": { loadEffectiveProduct: async () => ({ effId: (id: string) => id, meta: () => null }) },
    "@/lib/dealer-display-name.server": { loadDealerAliasNameMap: async () => new Map() },
  })<typeof import("./group-plan.server")>("src/features/planning/group-plan.server.ts");
}
const admin = { userId: "admin", role: "SUPER_ADMIN" } as never;
const filter = (includeUnplanned: boolean) => ({ buckets: ["approved" as const], view: "total" as const, monthIds: [], seasonMetrics: "approved" as const, includeUnplanned, collectCalendarActuals: true });
// Values built inside the loaded module come from another realm: compare them as plain JSON.
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));
const row = (report: { products: { productId: string; seasonSales: number; actual: { qty: number; amount: number } }[] }, id: string) => report.products.find((product) => product.productId === id)!;

async function main() {
  const { getGroupProductPlan } = service([july]);

  // Approved only: dealer A is in the approved seasonal plan, so EVERY month counts — July from the upload store
  // (replacing the older MonthlyEntry 5) and August from its plan-line actual, although August has no monthly plan.
  const approved = await getGroupProductPlan(admin, "cg", "kharif", filter(false));
  assert.equal(row(approved, X).seasonSales, 10 + 7, "July X comes from the uploaded month (not the older plan-line 5); August counts too");
  assert.equal(row(approved, X).actual.qty, 10 + 7);
  assert.equal(row(approved, Y).actual.qty, 2);
  assert.ok(!approved.creditDealerProducts?.some((dealer) => dealer.dealerId === B), "the dealer without a seasonal plan is not Approved");
  assert.equal(approved.filter.includeUnplanned, false);
  console.log("  ok  approved seasonal dealers count in every month; the upload store replaces older plan-line actuals");

  // Unplanned adds the dealer that is in no seasonal plan.
  const all = await getGroupProductPlan(admin, "cg", "kharif", filter(true));
  assert.equal(row(all, X).actual.qty, 10 + 4 + 7, "July upload (A 10, B 4) + August fallback (A 7)");
  assert.equal(row(all, X).actual.amount, 100 + 40 + 70);
  assert.deepEqual(plain(all.officers.withUnplannedSales?.map((officer) => officer.id)), [O1]);
  assert.ok(all.creditDealerProducts?.some((dealer) => dealer.dealerId === B), "sidebar rows list the dealer without a plan");
  console.log("  ok  Unplanned adds dealers that are not in an approved seasonal plan");

  // Plan View: Planned = dealer has a seasonal target for the product; everything else is Unplanned.
  const splits = computePlanSplits(all.products, all.dealerProducts ?? []);
  assert.equal(splits.get(X)!.planned.actual.qty, 17, "dealer A has a target for X");
  assert.equal(splits.get(X)!.unplanned.actual.qty, 4, "dealer B has no plan");
  assert.deepEqual(plain(splits.get(X)!.plannedDealerIds), [A]);
  assert.equal(splits.get(Y)!.unplanned.actual.qty, 2, "auto-added product without a target is Unplanned");
  assert.equal(splits.get(Y)!.planned.actual.qty, 0);
  const classified = await getGroupProductPlan(admin, "cg", "kharif", {
    ...filter(true), productView: "plan", seasonMetrics: "filters", buckets: ["draft"],
  });
  assert.deepEqual(plain(classified.dealerProducts?.filter(row => row.approvedSeasonProduct).map(row => [row.dealerId, row.productId])), [[A, X]],
    "Only a genuine product on the approved seasonal plan qualifies, even when viewing other plan types and baseline figures");
  assert.equal(classified.dealerProducts?.find(row => row.dealerId === A && row.productId === X)?.seasonQty, 0);
  console.log("  ok  Plan View splits uploaded sales and classifies from the approved seasonal plan independently of displayed metrics");

  // Before the store has a month, every dealer keeps its MonthlyEntry actuals (no double counting).
  const legacy = await service([]).getGroupProductPlan(admin, "cg", "kharif", filter(true));
  assert.equal(row(legacy, X).actual.qty, 5 + 7);
  assert.ok(!legacy.creditDealerProducts?.some((dealer) => dealer.dealerId === B));
  // A one-officer upload covering only B: A keeps its plan-line actual for July.
  const partial = await service([{ ...july, complete: false, coveredDealerIds: [B], actuals: [actual(B, X, 4, 40), actual(A, X, 99, 990)] }])
    .getGroupProductPlan(admin, "cg", "kharif", filter(true));
  assert.equal(row(partial, X).actual.qty, 5 + 4 + 7, "uncovered A uses MonthlyEntry; covered B uses the upload");
  console.log("  ok  months or dealers not in the store fall back to plan-line actuals");

  // Tally Sales on: a dealer covered by a verified Tally month uses Tally (exact quantity); a dealer the Tally
  // month does not cover falls back to the uploaded month; months without either use plan-line actuals.
  const tallyJuly = { id: "snap-7", monthKey: "2026-07", actualDealerIds: [A], summary: { held: [] }, jobId: "job-7",
    observedAt: new Date("2026-08-01T00:00:00Z"), actuals: [actual(A, X, 11.5, 115)] };
  const layered = await service([july], { snapshots: [tallyJuly] }).getGroupProductPlan(admin, "cg", "kharif", filter(true));
  assert.equal(row(layered, X).actual.qty, 11.5 + 4 + 7, "A from Tally (11.5, not the uploaded 10), B from the upload, August from plan lines");
  assert.equal(row(layered, X).actual.amount, 115 + 40 + 70);
  assert.equal(row(layered, Y).actual.qty, 0, "the uploaded Y line of A is replaced by A's Tally month");
  assert.ok(Array.isArray(layered.dealerCredits), "credit notes are read only with Tally Sales");
  assert.equal(legacy.dealerCredits, undefined);
  console.log("  ok  Tally Sales month first, then the uploaded month, then plan-line actuals");

  // Sales Upload writes the month store: a full upload replaces the month, one officer only their dealers.
  const calls: { op: string; args: Record<string, unknown> }[] = [];
  const month = { id: "m-7", complete: false, coveredDealerIds: ["old"] };
  const uploadPrisma = {
    salesUploadMonth: {
      upsert: async () => month,
      update: async (args: Record<string, unknown>) => { calls.push({ op: "update", args }); return month; },
    },
    salesUploadActual: {
      deleteMany: async (args: Record<string, unknown>) => { calls.push({ op: "delete", args }); return { count: 0 }; },
      createMany: async (args: Record<string, unknown>) => { calls.push({ op: "create", args }); return { count: 0 }; },
    },
    dealerAssignment: { findMany: async () => [{ dealerId: B }] },
    $transaction: async (ops: Promise<unknown>[]) => Promise.all(ops),
  };
  const { saveUploadedMonth } = testLoader({
    "@/lib/prisma": { prisma: uploadPrisma },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/audit": {},
    "@/lib/dealer-resolver": {},
    "@/lib/product-resolver": {},
  })<typeof import("@/features/sales-upload/service.server")>("src/features/sales-upload/service.server.ts");
  const matched = [
    { dealerId: A, productId: X, qty: 2.4, amount: 24 }, { dealerId: A, productId: X, qty: 1.4, amount: 14 },
    { dealerId: B, productId: X, qty: 4, amount: 40 }, { dealerId: B, productId: Y, qty: 0, amount: 0 },
  ];
  await saveUploadedMonth("2026-07", matched, undefined, [A]);
  assert.deepEqual(plain(calls.find((call) => call.op === "delete")!.args), { where: { monthId: "m-7" } });
  assert.deepEqual(plain(calls.find((call) => call.op === "create")!.args.data), [
    { dealerId: A, productId: X, quantity: 3, amount: 38, monthId: "m-7" },
    { dealerId: B, productId: X, quantity: 4, amount: 40, monthId: "m-7" },
  ], "rows merge per dealer-product, quantities round per row like plan-line actuals, empty rows drop");
  assert.deepEqual(plain(calls.find((call) => call.op === "update")!.args.data), { complete: true, coveredDealerIds: [] });

  calls.length = 0;
  await saveUploadedMonth("2026-07", matched, O1, []);
  assert.deepEqual(plain(calls.find((call) => call.op === "delete")!.args), { where: { monthId: "m-7", dealerId: { in: [B] } } });
  assert.deepEqual(plain((calls.find((call) => call.op === "create")!.args.data as { dealerId: string }[]).map((row) => row.dealerId)), [B]);
  assert.deepEqual(plain(calls.find((call) => call.op === "update")!.args.data), { coveredDealerIds: ["old", B] });
  console.log("  ok  Sales Upload replaces the month (all officers) or only the selected officer's dealers");

  // Access: a Sales Officer sees only their own state and their own figures, whatever Team Member is asked for.
  const officer = { userId: O1, role: "SALES_OFFICER", groupId: "cg" } as never;
  officerQueries.length = 0;
  await getGroupProductPlan(officer, "cg", "kharif", { ...filter(true), officerId: "someone-else" });
  assert.equal(officerQueries[0]!.id, O1, "the report is limited to the signed-in Sales Officer");
  await assert.rejects(getGroupProductPlan(officer, "mp", "kharif", filter(true)), /own state/);
  const manager = { userId: "rm", role: "REGIONAL_MANAGER", groupId: "cg" } as never;
  officerQueries.length = 0;
  await getGroupProductPlan(manager, "cg", "kharif", filter(true));
  assert.equal(officerQueries[0]!.id, undefined, "a Regional Manager sees every team member of their state");
  await assert.rejects(getGroupProductPlan(manager, "mp", "kharif", filter(true)), /own state/);
  await assert.rejects(getGroupProductPlan({ userId: "x", role: "VIEWER", groupId: "cg" } as never, "cg", "kharif", filter(true)), /Only an admin/);
  console.log("  ok  Sales Officers see only their own figures; managers and officers only their own state");

  console.log("\nTerritory Plan uploaded sales: 7 checks passed");
}

main().catch((error) => { console.error(error); process.exit(1); });
