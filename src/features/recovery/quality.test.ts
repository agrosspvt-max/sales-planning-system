/** Recovery Quality Report: calculations, report filters and access. No database: the server module runs with in-memory fakes. */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { testLoader, TestApiError } from "@/features/dealer-tags/test-loader";
import { calculateBillClearing, calculatePaymentIntervals, matchesDealerTagFilter, openingOutstanding, parseDealerTagFilter, partialMonthThrough, type RecoveryQualityReport } from "./quality";
import { dealerTagSummary } from "./dealer-tag-filter";

// Dealer Tag filter (multi-select) — parsing, matching and the button text
assert.deepEqual(parseDealerTagFilter("defaulter, legal,LEGAL,nope"), ["LEGAL", "DEFAULTER"], "valid tags only, deduplicated, in filter order");
assert.deepEqual(parseDealerTagFilter(undefined), []);
const activeDefaulter = { inactive: false, tags: ["ACTIVE", "DEFAULTER"] }, inactiveLegal = { inactive: true, tags: ["INACTIVE", "LEGAL"] };
assert.equal(matchesDealerTagFilter(activeDefaulter, []), true, "nothing ticked = every active dealer");
assert.equal(matchesDealerTagFilter(inactiveLegal, []), false, "inactive dealers stay hidden by default");
assert.equal(matchesDealerTagFilter(activeDefaulter, ["LEGAL", "DEFAULTER"]), true, "any of the ticked tags");
assert.equal(matchesDealerTagFilter(inactiveLegal, ["LEGAL"]), false, "an inactive dealer shows only through Inactive");
assert.equal(matchesDealerTagFilter(inactiveLegal, ["LEGAL", "INACTIVE"]), true);
assert.equal(dealerTagSummary([]), "All dealers");
assert.equal(dealerTagSummary(["DEFAULTER", "LEGAL"]), "Legal, Defaulter");
assert.equal(dealerTagSummary(["ACTIVE", "LEGAL", "DEFAULTER"]), "3 tags");
import { recoveryMonthHeading } from "./quality-explanations";
import { apiPermission } from "@/features/accounts/route-permissions";

// ---- 1. Average Payment Days: receipts on the same day are one payment
const intervals = calculatePaymentIntervals([
  { date: "2026-09-21", amount: 100, reference: "R1" },
  { date: "2026-10-21", amount: 100, reference: "R2" },
  { date: "2026-11-20", amount: 300.1, reference: "R3" },
  { date: "2026-11-20", amount: 200.2, reference: "R4" },
]);
assert.deepEqual(intervals.gaps, [30, 30], "two receipts on 20 Nov do not add a 0-day gap");
assert.equal(intervals.average, 30);
assert.deepEqual(intervals.receipts.map((r) => r.date), ["2026-09-21", "2026-10-21", "2026-11-20"], "latest three payment dates, oldest first");
assert.equal(intervals.receipts[2].amount, 500.3, "same-day receipts are added in paise");
assert.equal(intervals.receipts[2].reference, "R3, R4", "every receipt reference of the day is kept");
assert.equal(calculatePaymentIntervals([{ date: "2026-11-20", amount: 1 }, { date: "2026-11-20", amount: 2 }, { date: "2026-10-01", amount: 3 }]).average, null,
  "three receipts on two dates are two payments: no average");
assert.equal(calculatePaymentIntervals([]).average, null);

// ---- 2. Average Bill Clearing Days (unchanged rules)
const bill = (id: string, date: string) => ({ id, number: id, date, references: [id], amount: 1000, cash: false });
const cleared = calculateBillClearing([bill("S1", "2026-10-01"), bill("S2", "2026-10-05"), bill("S3", "2026-10-10")], [
  { receiptId: "a", reference: "S1", date: "2026-10-11", amount: 400 },
  { receiptId: "b", reference: "S1", date: "2026-10-21", amount: 600 },
  { receiptId: "c", reference: "S2", date: "2026-10-05", amount: 1000 },
  { receiptId: "d", reference: "S3", date: "2026-10-30", amount: 1000 },
]);
assert.deepEqual(cleared.bills.map((b) => [b.number, b.days]), [["S3", 20], ["S1", 20], ["S2", 0]], "the final linked payment is the clearing date");
assert.equal(cleared.average, 40 / 3);
assert.equal(calculateBillClearing([bill("S1", "2026-10-01")], [{ receiptId: "a", reference: "S1", date: "2026-10-11", amount: 999.99 }]).bills.length, 0, "a bill short by one paisa is not cleared");

// ---- 3. Opening outstanding falls back to Outstanding, as Territory Recovery does
assert.equal(openingOutstanding({ outstandingTillDate: "2500.50", outstanding: "9000" }), 2500.5);
assert.equal(openingOutstanding({ outstandingTillDate: null, outstanding: "9000" }), 9000, "Outstanding Till not recorded → Outstanding");
assert.equal(openingOutstanding({ outstandingTillDate: 0, outstanding: "9000" }), 0, "a recorded zero is kept");
assert.equal(openingOutstanding(undefined), null, "no plan → no opening");

// ---- 4. A month still in progress is marked
assert.equal(partialMonthThrough("2026-12", "2026-12-08"), "2026-12-08");
assert.equal(partialMonthThrough("2026-12", "2026-12-31"), null, "the last day of the month completes it");
assert.equal(partialMonthThrough("2026-11", "2026-12-08"), null, "a past month is complete");
assert.equal(partialMonthThrough("2027-01", "2026-12-08"), null, "a future month is not partial");
assert.equal(partialMonthThrough("2028-02", "2028-02-28"), "2028-02-28", "leap year: 28 Feb is not the end of February 2028");
assert.equal(recoveryMonthHeading("2026-12", "2026-12-08"), "Dec 2026 (to 08/12/2026)");
assert.equal(recoveryMonthHeading("2026-11", "2026-12-08"), "Nov 2026");
assert.equal(recoveryMonthHeading("2026-12"), "Dec 2026");

// ---- 5. Access: the API needs Recovery Planning read; the Reports tab is shown only with it
assert.deepEqual(apiPermission("/api/recovery/quality", "GET"), ["recoveryPlanning", "read"]);
assert.match(readFileSync("src/app/api/recovery/quality/route.ts", "utf8"), /requirePermission\("recoveryPlanning", "read"\)/);
assert.match(readFileSync("src/app/(dashboard)/reports/page.tsx", "utf8"), /can\(user\.role, "recoveryPlanning", "read", user\.permissions\)/);

// ---- 6. The report service, with fakes for the database and published sources
type Call = { through: string; dealerIds: string[]; partyNames: string[] };
function service(options: { daybook?: boolean; scope?: { all: boolean; ids: string[] } } = {}) {
  const captureCalls: Call[] = [];
  let aliasLoads = 0;
  const dealers = [
    { id: "d1", name: "Dealer One", status: "ACTIVE", isActive: true, tagAssignments: [] },
    { id: "d2", name: "Dealer Two", status: "ACTIVE", isActive: true, tagAssignments: [{ tag: { name: "Defaulter" } }] },
  ];
  const prisma = {
    season: { findMany: async () => [] },
    dealer: { findMany: async ({ where }: { where: { id?: string } }) => dealers.filter((d) => !where?.id || d.id === where.id) },
    dealerAlias: { findMany: async () => {
      aliasLoads += 1;
      return [{ tallyName: "D1 TALLY", systemDealerId: "d1" }, { tallyName: "D2 TALLY", systemDealerId: "d2" }];
    } },
    user: { findMany: async () => [{ id: "so1", name: "Officer", group: { id: "g1", name: "CG" } }] },
    recoveryPlanDealer: {
      findMany: async () => [{
        dealerId: "d1", outstandingTillDate: null, outstanding: "1000.00", liveRecovery: "250.00",
        recoveryPlan: { seasonMonth: { calendarYear: 2026, calendarMonth: 11 } },
      }],
    },
    monthlyEntry: { findMany: async () => [] },
    dealerPaymentReceipt: {
      findMany: async ({ where }: { where: { dealerId: { in: string[] } } }) => where.dealerId.in.includes("d1") ? [
        { dealerId: "d1", receiptDate: new Date("2026-11-20"), amount: "300.00", voucherNumber: "R3" },
        { dealerId: "d1", receiptDate: new Date("2026-11-20"), amount: "200.00", voucherNumber: "R4" },
        { dealerId: "d1", receiptDate: new Date("2026-10-21"), amount: "100.00", voucherNumber: "R2" },
        { dealerId: "d1", receiptDate: new Date("2026-09-21"), amount: "100.00", voucherNumber: "R1" },
      ] : [],
    },
  };
  const load = testLoader({
    "@/lib/prisma": { prisma },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/daily-work": { currentBusinessDate: () => "2026-12-08" },
    "@/lib/scope": {
      getOfficerScope: async () => options.scope ?? { all: true, ids: [] },
      getCurrentOwnerByDealer: async (ids: string[]) => new Map(ids.map((id) => [id, "so1"])),
    },
    "@/lib/dealer-display-name.server": { loadDealerAliasNameMap: async () => new Map() },
    "./quality-sources.server": {
      publishedDaybookEnabled: () => options.daybook ?? false,
      loadPublishedReceiptMonths: async () => [],
      loadPublishedDaybookCaptures: async (through: string, dealerIds: string[], partyNames: string[]) => {
        captureCalls.push({ through, dealerIds, partyNames });
        return [];
      },
      loadPublishedRecoverySales: async () => ({
        uploads: [{ monthKey: "2026-11", complete: true, coveredDealerIds: [], actuals: [{ dealerId: "d1", amount: "500.00" }] }],
        tallySales: [],
      }),
    },
    "./receipt-days.server": {
      loadRecoveryReceiptDays: async () => ({ byDealer: new Map([["d1", [{ date: "2026-11-10", amount: 100 }]]]), verifiedMonths: new Set() }),
    },
  });
  const { getRecoveryQuality } = load<{ getRecoveryQuality: (ctx: unknown, params: Record<string, string>) => Promise<RecoveryQualityReport> }>("src/features/recovery/quality.server.ts");
  return { run: (params: Record<string, string>) => getRecoveryQuality({ userId: "admin", role: "SUPER_ADMIN" }, params), captureCalls, aliasLoads: () => aliasLoads };
}

/** Values made inside the test loader's sandbox have that sandbox's prototypes; compare plain copies. */
const plain = <T,>(value: T): T => JSON.parse(JSON.stringify(value));

async function rejects(promise: Promise<unknown>, status: number, message: string) {
  await assert.rejects(promise, (error: unknown) => error instanceof TestApiError && error.status === status && error.message === message);
}

(async () => {
  const { run, captureCalls } = service({ daybook: true });

  // Month range validation: a reversed range has its own message
  await rejects(run({ mode: "range", from: "2026-05", to: "2026-03" }), 422, "The To month must be the same as or after the From month.");
  await rejects(run({ mode: "range", from: "2024-01", to: "2026-01" }), 422, "Select a month range of up to 24 months.");
  await rejects(run({ mode: "range", from: "2026-05" }), 422, "Select the report months.");
  const twoYears = await run({ mode: "range", from: "2024-02", to: "2026-01" });
  assert.equal(twoYears.months.length, 24, "exactly 24 months is allowed");

  // A completed month: the report runs to its last day
  const november = await run({ mode: "month", from: "2026-11" });
  assert.equal(november.through, "2026-11-30");
  const one = november.rows.find((row) => row.dealerId === "d1")!;
  assert.equal(one.totalDue, 1500, "opening 1,000 (Outstanding, since Outstanding Till is empty) + November sales 500");
  assert.deepEqual(plain(one.monthly), [{ recovery: 250, percent: 0.25 }], "saved recovery 250 ÷ opening 1,000");
  assert.equal(one.paymentDays, 30, "the two receipts on 20 Nov are one payment");
  assert.equal(one.paymentAmount, 250, "Average Payment Amount still counts each November receipt: (300 + 200) ÷ 2");

  // The month in progress: the report runs to today and says so
  const december = await run({ mode: "month", from: "2026-12" });
  assert.equal(december.through, "2026-12-08");
  assert.equal(recoveryMonthHeading(december.months[0], december.through), "Dec 2026 (to 08/12/2026)");

  // Only the page's dealers and their own Tally party names are requested from the Daybook captures
  const call = captureCalls.at(-1)!;
  assert.deepEqual(plain(call.dealerIds), ["d1", "d2"]);
  assert.deepEqual(plain(call.partyNames).sort(), ["D1 TALLY", "D2 TALLY", "Dealer One", "Dealer Two"], "aliases and the dealers' own names");
  captureCalls.length = 0;
  const detail = await run({ mode: "month", from: "2026-11", detailDealer: "d1" });
  assert.equal(detail.rows.length, 1);
  assert.equal(detail.rows[0].breakdown?.opening, 1000, "the breakdown shows the opening actually used");
  assert.deepEqual(plain(detail.rows[0].breakdown?.paymentIntervals.gaps), [30, 30]);
  assert.deepEqual(plain(captureCalls), [{ through: "2026-11-30", dealerIds: ["d1"], partyNames: ["D1 TALLY", "Dealer One"] }],
    "a single dealer's explanation loads only that dealer's Tally data");

  // Tag filter still applies before the Tally request
  captureCalls.length = 0;
  const defaulters = await run({ mode: "month", from: "2026-11", tag: "DEFAULTER" });
  assert.deepEqual(plain(defaulters.rows.map((row) => row.dealerId)), ["d2"]);
  assert.deepEqual(plain(captureCalls.map((c) => c.dealerIds)), [["d2"]]);
  // Dealer Tag is multi-select: any of the ticked tags
  const either = await run({ mode: "month", from: "2026-11", tag: "DEFAULTER,ACTIVE" });
  assert.deepEqual(plain(either.rows.map((row) => row.dealerId)), ["d1", "d2"], "Active OR Defaulter");
  const inactiveOnly = await run({ mode: "month", from: "2026-11", tag: "INACTIVE" });
  assert.deepEqual(plain(inactiveOnly.rows.map((row) => row.dealerId)), [], "no inactive dealers here");
  await assert.rejects(run({ mode: "month", from: "2026-11", tag: "DEFAULTER,BOGUS" }), "an unknown tag is refused");

  // With Daybook sync off, no dealer names, aliases or captures are loaded
  const off = service({ daybook: false });
  await off.run({ mode: "month", from: "2026-11" });
  assert.equal(off.captureCalls.length, 0);
  assert.equal(off.aliasLoads(), 0);

  console.log("quality.test.ts — all assertions passed");
})().catch((error) => { console.error(error); process.exit(1); });
