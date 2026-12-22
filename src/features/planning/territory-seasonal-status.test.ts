import assert from "node:assert/strict";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";
import { planSourceTestDb } from "./plan-source-test-db";
import { includesTerritorySale, isSeasonalPlanMember, seasonalBucketByDealer } from "./territory-sales";

/**
 * Territory Plan status rule: the Approved / Submitted / Draft filter selects DEALERS by their SEASONAL plan only.
 *   - Approved = the dealer is in an approved seasonal plan; its sales count in every month of the period,
 *     whether or not that month has an approved monthly plan.
 *   - Monthly plan quantities still need an approved (selected) month plan AND a selected dealer.
 *   - Unplanned adds every dealer that is not in an approved seasonal plan.
 *
 * Months: Jul = approved monthly plan, Aug = draft monthly plan, Sep = no monthly plan.
 * O1's APPROVED seasonal plan p1 holds:
 *   A  genuine member (target X 100; monthly plan Jul 10, Aug 20)
 *   C  added from Monthly Planning (like the audit's Rajoriya / Banke Bihari): approved Jul month plan 30
 *   D  marked No Plan (leftover target 50)
 *   E  only an Auto Added product
 *   G  genuine member of p1 but now owned by O2 (reassigned)
 * O2's SUBMITTED seasonal plan p2 holds F (target X 40). B is in no seasonal plan at all.
 */
const O1 = "o1", O2 = "o2", X = "x", Y = "y";
const product = (id: string) => ({ name: id === X ? "XENON" : "YARROW", technicalName: null, rate: 10, nbvPercent: 50 });
const entry = (seasonMonthId: string, planQty: number) => ({ seasonMonthId, planQty, planValue: 0, saleQty: 0, saleValue: 0 });
const line = (productId: string, target: number, entries: ReturnType<typeof entry>[] = [], extra: Record<string, unknown> = {}) => ({
  productId, inputMode: "TOTAL_QUANTITY", inputValue: target, rateSnapshot: 10, nbvPercentSnapshot: 50, packs: [],
  isAdditional: false, isAutoAdded: false, product: product(productId), monthlyEntries: entries, ...extra,
});
const dealer = (id: string) => ({ id, name: `Dealer ${id}`, isActive: true, status: "ACTIVE" });
const pd = (seasonPlanId: string, id: string, lines: unknown[], extra: Record<string, unknown> = {}) =>
  ({ seasonPlanId, noPlan: false, fromMonthlyPlan: false, dealer: dealer(id), lines, ...extra });
const planDealers = [
  pd("p1", "A", [line(X, 100, [entry("jul", 10), entry("aug", 20)])]),
  pd("p1", "C", [line(X, 0, [entry("jul", 30)], { isAdditional: true })], { fromMonthlyPlan: true }),
  pd("p1", "D", [line(X, 50)], { noPlan: true }),
  pd("p1", "E", [line(Y, 0, [], { isAutoAdded: true })]),
  pd("p1", "G", [line(X, 60)]),
  pd("p2", "F", [line(X, 40)]),
];
const owners = new Map([["A", O1], ["B", O1], ["C", O1], ["D", O1], ["E", O1], ["F", O2], ["G", O2]]);
const sale = (dealerId: string, productId: string, quantity: number) =>
  ({ dealerId, productId, quantity, amount: quantity * 10, dealer: { id: dealerId, name: `Dealer ${dealerId}` }, product: product(productId) });
const uploads = [
  { monthKey: "2026-07", complete: true, coveredDealerIds: [], actuals: [sale("A", X, 5), sale("B", X, 4), sale("C", X, 3), sale("E", Y, 2)] },
  { monthKey: "2026-08", complete: true, coveredDealerIds: [], actuals: [sale("A", X, 6), sale("D", X, 1), sale("F", X, 7), sale("G", X, 8)] },
  { monthKey: "2026-09", complete: true, coveredDealerIds: [], actuals: [sale("A", X, 9)] },
];

function fakePrisma(tally?: { snapshots: unknown[] }, olderApproval = false) {
  const dealerRows = olderApproval
    ? [...planDealers, pd("p0", "A", [line(X, 900)]), pd("p0", "B", [line(Y, 50)])]
    : planDealers;
  return {
    userGroup: { findUnique: async () => ({ name: "MP" }) },
    season: { findUnique: async () => ({ name: "Kharif", year: 2026, seasonalMode: "TOTAL_QUANTITY", monthlyMode: "TOTAL_QUANTITY",
      months: [
        { id: "jul", name: "July", order: 1, calendarMonth: 7, calendarYear: 2026 },
        { id: "aug", name: "August", order: 2, calendarMonth: 8, calendarYear: 2026 },
        { id: "sep", name: "September", order: 3, calendarMonth: 9, calendarYear: 2026 },
      ] }) },
    packSize: { findMany: async () => [] },
    user: { findMany: async () => [{ id: O1, name: "Officer One" }, { id: O2, name: "Officer Two" }] },
    seasonPlan: { findMany: async () => [
      { id: "p1", officerId: O1, version: 2, status: "APPROVED", isActiveVersion: true },
      ...(olderApproval ? [{ id: "p0", officerId: O1, version: 1, status: "APPROVED", isActiveVersion: false }] : []),
      { id: "p2", officerId: O2, version: 1, status: "PENDING_RM", isActiveVersion: false },
    ] },
    monthlyPlan: { findMany: async () => [
      { seasonPlanId: "p1", seasonMonthId: "jul", status: "APPROVED" },
      { seasonPlanId: "p1", seasonMonthId: "aug", status: "DRAFT" },
    ] },
    planDealer: { findMany: async ({ where }: { where: { seasonPlanId?: { in?: string[] } } }) =>
      structuredClone(dealerRows.filter((row) => !where.seasonPlanId?.in || where.seasonPlanId.in.includes(row.seasonPlanId))) },
    salesUploadMonth: { findMany: async () => structuredClone(uploads) },
    tallySalesSnapshot: { findMany: async (args: { select?: { actuals?: unknown } }) => {
      const snaps = tally?.snapshots ?? [];
      return structuredClone(args.select?.actuals ? snaps : (snaps as { id: string; jobId: string }[]).map(({ id, jobId }) => ({ id, jobId })));
    } },
    tallySalesVoucher: { groupBy: async () => [], findMany: async () => [] },
    dealer: { findMany: async () => [...owners.keys()].map((id) => ({ id, name: `Dealer ${id}` })) },
    dealerAlias: { findMany: async () => [] },
  };
}
function service(tally?: { snapshots: unknown[] }, olderApproval = false) {
  return testLoader({
    "@/lib/prisma": { prisma: planSourceTestDb(fakePrisma(tally, olderApproval), { assignments: [...owners] }) },
    "@/features/tally/rollout": { salesSyncEnabled: () => !!tally },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/scope": { getCurrentOwnerByDealer: async (ids: string[]) => new Map(ids.flatMap((id) => owners.has(id) ? [[id, owners.get(id)!]] : [])) },
    "@/features/users/catalogue.server": { clearanceMapForGroup: async () => new Map() },
    "@/features/products/merge.server": { loadEffectiveProduct: async () => ({ effId: (id: string) => id, meta: () => null }) },
    "@/lib/dealer-display-name.server": { loadDealerAliasNameMap: async () => new Map() },
  })<typeof import("./group-plan.server")>("src/features/planning/group-plan.server.ts");
}
const admin = { userId: "admin", role: "SUPER_ADMIN" } as never;
type Bucket = "approved" | "submitted" | "draft";
const query = (buckets: Bucket[], extra: Record<string, unknown> = {}) =>
  ({ buckets, view: "total" as const, monthIds: [] as string[], seasonMetrics: "approved" as const, includeUnplanned: false, collectCalendarActuals: true, ...extra });
type Report = Awaited<ReturnType<ReturnType<typeof service>["getGroupProductPlan"]>>;
const row = (report: Report, id: string) => report.products.find((p) => p.productId === id);
const dealersOf = (report: Report) => [...new Set((report.dealerProducts ?? []).map((d) => d.dealerId))].sort();
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

async function main() {
  let checks = 0;
  const ok = (name: string) => { checks++; console.log(`  ok  ${name}`); };

  // Pure rule pieces.
  assert.equal(isSeasonalPlanMember({ lines: [{}] }), true);
  assert.equal(isSeasonalPlanMember({ noPlan: true, lines: [{}] }), false);
  assert.equal(isSeasonalPlanMember({ fromMonthlyPlan: true, lines: [{}] }), false);
  assert.equal(isSeasonalPlanMember({ lines: [{ isAdditional: true }, { isAutoAdded: true }] }), false);
  assert.equal(isSeasonalPlanMember({ lines: [] }), false);
  const both = seasonalBucketByDealer(
    [{ seasonPlanId: "d", dealer: { id: "Z" }, lines: [{}] }, { seasonPlanId: "a", dealer: { id: "Z" }, lines: [{}] }],
    new Map([["d", "draft" as const], ["a", "approved" as const]]), () => true);
  assert.equal(both.get("Z"), "approved", "approved wins over a newer draft");
  assert.equal(includesTerritorySale("approved", new Set(["approved"]), false), true);
  assert.equal(includesTerritorySale(null, new Set(["approved"]), false), false);
  assert.equal(includesTerritorySale("submitted", new Set(["approved"]), true), true, "Unplanned adds non-approved dealers");
  assert.equal(includesTerritorySale("approved", new Set(["submitted"]), true), false, "Unplanned never adds approved dealers");
  ok("membership: No Plan, from-Monthly-Planning and Additional/Auto-Added-only dealers are not in the seasonal plan");

  const { getGroupProductPlan } = service();

  // Approved only, Seasonal Total.
  const approved = await getGroupProductPlan(admin, "mp", "kharif", query(["approved"]));
  assert.deepEqual(dealersOf(approved), ["A"], "only the genuine approved-seasonal dealer appears");
  assert.equal(row(approved, X)!.actual.qty, 5 + 6 + 9, "A counts in Jul (approved MP), Aug (draft MP) and Sep (no MP)");
  assert.equal(row(approved, X)!.actual.amount, 200);
  assert.equal(row(approved, X)!.seasonSales, 20);
  assert.equal(row(approved, Y), undefined, "E (auto-added only) is not Approved");
  ok("Approved: sales of dealers in an approved seasonal plan count in every month, regardless of monthly plan status");

  assert.equal(row(approved, X)!.seasonQty, 100, "Season Qty: A only (D's No Plan leftover 50 and reassigned G excluded)");
  assert.equal(row(approved, X)!.total.qty, 100, "Seasonal Total plan: A only");
  assert.equal(row(approved, X)!.plannedAllMonths, 10, "Planned (All Months): A's approved Jul only — Aug is a draft month plan, C is not Approved");
  ok("Approved: plan figures exclude dealers outside the approved seasonal plan; month plans still need approval");

  const fromEitherVersion = await service(undefined, true).getGroupProductPlan(admin, "mp", "kharif", query(["approved"]));
  assert.deepEqual(dealersOf(fromEitherVersion), ["A", "B"]);
  assert.equal(row(fromEitherVersion, X)!.actual.qty, 24, "B's sales count through the older approved seasonal plan");
  assert.equal(row(fromEitherVersion, X)!.seasonQty, 100, "A's older approval does not double count its target");
  assert.equal(row(fromEitherVersion, Y)!.seasonQty, 50, "B's only approved seasonal target counts");
  ok("Approved qualifies dealers across versions and counts seasonal figures once per dealer");

  // Specific month views.
  const aug = await getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { view: "month", monthIds: ["aug"] }));
  assert.equal(row(aug, X)!.actual.qty, 6, "August sale of A counts although its month plan is only a draft");
  assert.equal(row(aug, X)!.total.qty, 0, "the draft August month plan quantity does not count as Approved");
  const jul = await getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { view: "month", monthIds: ["jul"] }));
  assert.equal(row(jul, X)!.total.qty, 10, "July approved month plan: A 10; C's 30 is excluded (not in the seasonal plan)");
  assert.equal(row(jul, X)!.actual.qty, 5);
  const augWithDraft = await getGroupProductPlan(admin, "mp", "kharif", query(["approved", "draft"], { view: "month", monthIds: ["aug"] }));
  assert.equal(row(augWithDraft, X)!.total.qty, 20, "ticking Draft as well adds A's draft August month plan");
  ok("Month view: sales follow the seasonal status; monthly plan quantities follow their own month plan status");

  // Unplanned adds everyone not approved: B (no plan), C, D, E, F (submitted) and G (reassigned away from p1).
  const unplanned = await getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { includeUnplanned: true }));
  assert.equal(row(unplanned, X)!.actual.qty, 20 + 4 + 3 + 1 + 7 + 8);
  assert.equal(row(unplanned, Y)!.actual.qty, 2);
  assert.deepEqual(dealersOf(unplanned), ["A", "B", "C", "D", "E", "F", "G"]);
  assert.equal(row(unplanned, X)!.plannedAllMonths, 10 + 30, "with Unplanned, C's approved July month plan shows again");
  assert.deepEqual(plain(unplanned.officers.withUnplannedSales?.map((o) => o.id)), [O1, O2]);
  const approvedDrawer = row(unplanned, X)!.drawer.filter((d) => d.bucket === "approved").map((d) => d.dealerId).sort();
  assert.deepEqual(plain(approvedDrawer), ["A"], "product drawer: only A sits under Approved");
  ok("Unplanned adds every dealer that is not in an approved seasonal plan");

  // Submitted only: dealers of submitted seasonal plans; approved dealers do not appear.
  const submitted = await getGroupProductPlan(admin, "mp", "kharif", query(["submitted"]));
  assert.deepEqual(dealersOf(submitted).filter((id) => id !== "A"), ["F"], "F is the submitted-seasonal dealer");
  assert.equal(row(submitted, X)!.actual.qty, 7, "only F's sales; A (approved) is not Submitted");
  assert.equal(row(submitted, X)!.total.qty, 40);
  ok("Submitted: selects dealers in a submitted seasonal plan only");

  // Dealer Summary tab (grouped by dealer) uses the same rule.
  const dealerView = await getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { groupBy: "dealer" }));
  assert.deepEqual(dealersOf(dealerView), ["A"]);
  assert.deepEqual(plain(dealerView.officers.byBucket.approved.map((o) => o.id)), [O1]);
  ok("Dealer Summary: Approved lists only dealers in an approved seasonal plan");

  // Tally Sales on: bills and credit notes follow the same seasonal rule (Sep has no monthly plan).
  const sepSnap = { id: "snap-9", monthKey: "2026-09", actualDealerIds: ["A", "B"], summary: { held: [] }, jobId: "job-9",
    observedAt: new Date("2026-10-01T00:00:00Z"), actuals: [sale("A", X, 9), sale("B", X, 2)] };
  const tally = service({ snapshots: [sepSnap] });
  const billsA = await tally.getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { groupBy: "dealer" }), "A");
  assert.deepEqual(plain(billsA.dealerBillScope), [{ snapshotId: "snap-9", monthKey: "2026-09" }], "A's September bills open under Approved");
  const billsB = await tally.getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { groupBy: "dealer" }), "B");
  assert.deepEqual(plain(billsB.dealerBillScope), [], "B (no seasonal plan) has no bills under Approved");
  const billsBUnplanned = await tally.getGroupProductPlan(admin, "mp", "kharif", query(["approved"], { groupBy: "dealer", includeUnplanned: true }), "B");
  assert.equal(billsBUnplanned.dealerBillScope?.length, 1, "…and they open with Unplanned");
  ok("Tally bills follow the seasonal rule too");

  console.log(`\nTerritory Plan seasonal status rule: ${checks} checks passed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
