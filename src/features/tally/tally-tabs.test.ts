import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  TALLY_TABS, readTallyView, tallyViewQuery, openTally, connectorState, agingIssues, salesIssues, daybookIssues,
  missingIssues, noPlanMonths, issuesEmptyState, type IssueSource, type IssueSourceStatus,
} from "./tally-tabs";

const P = (q: string) => new URLSearchParams(q);

// Six tabs in the agreed order; Overview by default; junk in the address bar is ignored.
assert.deepEqual([...TALLY_TABS], ["overview", "sales", "daybook", "aging", "missing", "issues"]);
assert.equal(readTallyView(P("")).tab, "overview");
assert.equal(readTallyView(P("tab=nonsense&month=2026-13")).tab, "overview");
assert.equal(readTallyView(P("month=2026-13")).salesMonth, undefined);

// Round trip: tab, sales month, daybook range, missing sub-tab and the dealer being looked up survive reload.
const full = readTallyView(P("tab=missing&month=2026-11&dfrom=2026-09&dto=2026-10&missing=products&product=MAXX&pmonth=2026-11"));
assert.equal(full.tab, "missing");
assert.equal(full.salesMonth, "2026-11");
assert.deepEqual([full.daybookFrom, full.daybookTo], ["2026-09", "2026-10"]);
assert.equal(full.missing, "products");
assert.deepEqual(readTallyView(P(tallyViewQuery(full).slice(1))), full);
assert.equal(tallyViewQuery(readTallyView(P(""))), "", "Overview with nothing chosen keeps a clean address");
const reversed = readTallyView(P("dfrom=2026-10&dto=2026-09"));
assert.equal(reversed.daybookFrom, undefined, "a reversed Daybook range is ignored");

// Opening a tab keeps the chosen months (switching never drops them); a dealer lookup only travels to Missing Records.
const onSales = { ...readTallyView(P("tab=issues&month=2026-11&dfrom=2026-10")), dealer: "Old" };
const toDaybook = openTally(onSales, { tab: "daybook" });
assert.equal(toDaybook.salesMonth, "2026-11");
assert.equal(toDaybook.daybookFrom, "2026-10");
assert.equal(toDaybook.dealer, undefined);
assert.equal(openTally(onSales, { tab: "missing", dealer: "Ram Traders" }).dealer, "Ram Traders");

// Connector state: last contact within 2 minutes is online; distinct texts for not set up / disabled / feature off.
const now = Date.parse("2026-12-22T10:00:00Z");
assert.equal(connectorState({ data: { configured: true, enabled: true, lastSeenAt: "2026-12-22T09:59:00Z" } }, now), "online");
assert.equal(connectorState({ data: { configured: true, enabled: true, lastSeenAt: "2026-12-22T09:50:00Z" } }, now), "stale");
assert.equal(connectorState({ data: { configured: true, enabled: true, lastSeenAt: null } }, now), "never");
assert.equal(connectorState({ data: { configured: false } }, now), "not_set_up");
assert.equal(connectorState({ data: { configured: true, enabled: false } }, now), "disabled");
assert.equal(connectorState({ error: { status: 503 } }, now), "disabled_feature");
assert.equal(connectorState({ error: { status: 500 } }, now), "error");

// Aging: held balances → Issues with the Recovery balance check beside the dealer; ledger-vs-bills and ambiguous kept apart.
const aging = agingIssues({
  configured: true, enabled: true, lastError: "SOME_DEALERS_HELD_FOR_REVIEW",
  job: { id: "j1", status: "COMPLETE", summary: { held: [
    { name: "Ram Traders", reason: "BILLS_LEDGER_MISMATCH" },
    { name: "Shyam Agro", reason: "MULTIPLE_LIVE_LEDGERS_FOR_DEALER" },
    { name: "Gita Seeds", reason: "LEDGER_UNAVAILABLE" },
  ] } },
}, true);
assert.deepEqual(aging.map((i) => i.kind), ["ledger_mismatch", "ambiguous", "held"], "held-for-review is not a failed sync");
assert.deepEqual(aging[0].actions[0], { kind: "diagnostic", ledgerName: "Ram Traders", jobId: "j1" });
assert.equal(agingIssues({ configured: true, job: { id: "j", status: "COMPLETE", summary: { held: [{ name: "X", reason: "LEDGER_UNAVAILABLE" }] } } }, false)[0].actions.some((a) => a.kind === "diagnostic"), false, "no check while Daybook is off (as before)");
assert.equal(agingIssues({ configured: true, lastError: "BOOM", job: { id: "j", status: "FAILED" } }, false)[0].kind, "failed");

// Sales: failed months and held dealers open the Sales tab on that month.
const sales = salesIssues([
  { monthKey: "2026-11", job: { status: "FAILED", error: "TALLY_UNAVAILABLE" } },
  { monthKey: "2026-10", job: { status: "SUCCEEDED", summary: { held: [{ name: "Ram Traders", reason: "ALIAS_AMBIGUOUS" }] } } },
  { monthKey: "2026-09", job: null },
]);
assert.deepEqual(sales.map((i) => [i.kind, i.month]), [["failed", "2026-11"], ["ambiguous", "2026-10"]]);
assert.deepEqual(sales[0].actions[0], { kind: "open", target: { tab: "sales", salesMonth: "2026-11" } });

// Daybook: failures, vouchers to review, plan conflicts, kept figures and unclear dealer links; excluded vouchers stay out.
const daybook = daybookIssues([
  { month: "2026-11", job: { status: "FAILED", error: "LEASE_EXPIRED", summary: { review: [{ guid: "g", date: "d", voucherType: "Receipt", voucherNumber: "1", reason: "r" }] } }, published: null },
  { month: "2026-10", job: { status: "SUCCEEDED", error: null, summary: null }, published: { summary: {
    recoveryIssues: [{ dealerName: "Ram Traders", issue: "Multiple eligible Recovery plans" }],
    heldPrevious: ["Shyam Agro"],
    excludedVouchers: [{ guid: "x" } as never],
    dealerRows: [
      { key: "a", dealerName: "RAM TRADER", ledgers: [], liveRecovery: "0", srCr: "0", other: null, status: "Needs dealer link", candidates: ["Ram Traders"] },
      { key: "b", dealerName: "Cash", ledgers: [], liveRecovery: "0", srCr: "0", other: null, status: "Accounting ledger" },
    ],
  } } },
], (s) => s.dealerRows ?? []);
assert.deepEqual(daybook.map((i) => i.kind), ["failed", "review", "ambiguous", "held", "ambiguous"]);
const link = daybook[4].actions[0];
assert.deepEqual(link, { kind: "open", target: { tab: "missing", missing: "dealers", dealer: "RAM TRADER" } }, "an unclear dealer links to its record in Missing Records");
assert.ok(!daybook.some((i) => i.dealer === "Cash"), "an accounting ledger stays in its source report");

// Dealers without a Recovery plan are information, one entry per month, never an issue; two possible plans still are one.
const planMonths = [
  { month: "2026-04", job: null, published: { summary: { recoveryIssues: [
    { dealerName: "Shyam Agro", issue: "No eligible Recovery plan" }, { dealerName: "Gita Seeds", issue: "No eligible Recovery plan" }, { dealerName: "Ram Traders", issue: "Multiple eligible Recovery plans" },
  ] } } },
  { month: "2026-05", job: null, published: { summary: { recoveryIssues: [] } } },
  { month: "2026-06", job: null, published: null },
];
assert.deepEqual(daybookIssues(planMonths, () => []).map((i) => [i.dealer, i.reason]), [["Ram Traders", "Multiple eligible Recovery plans"]]);
assert.deepEqual(noPlanMonths(planMonths), [{ month: "2026-04", dealers: ["Gita Seeds", "Shyam Agro"] }]);

// Missing records are one linked summary each, not the full list.
assert.deepEqual(missingIssues({ unmatched: 12 }, 3).map((i) => [i.source, i.kind]), [["dealers", "missing"], ["products", "missing"]]);
assert.equal(missingIssues({ unmatched: 0 }, 0).length, 0);

// Empty Issues never says "No issues found" unless something actually published.
const src = (o: Partial<Record<IssueSource, IssueSourceStatus["state"]>>) =>
  Object.fromEntries((["aging", "sales", "daybook", "dealers", "products"] as const).map((k) => [k, { state: o[k] ?? "disabled" }])) as Record<IssueSource, IssueSourceStatus>;
assert.equal(issuesEmptyState(src({ aging: "ok", sales: "empty" })), "none");
assert.equal(issuesEmptyState(src({ aging: "empty", sales: "empty" })), "no_data");
assert.equal(issuesEmptyState(src({})), "disabled");
assert.equal(issuesEmptyState(src({ aging: "ok", sales: "error" })), "error");

// Page wiring: every tab stays mounted (hidden), the address bar holds the view, and existing permissions are passed through.
const page = readFileSync("src/features/tally/settings.tsx", "utf8");
assert.ok(page.includes("hidden={tab !== active}"), "panels are hidden, not unmounted");
assert.ok(page.includes("router[mode](pathname + tallyViewQuery(next)") && page.includes("onClick={() => open({ tab: t })}"), "tab clicks push history (Back works)");
assert.ok(page.includes("data-tally-status-line") && page.includes("data-running"), "status line with in-progress syncs on every tab");
assert.ok(page.includes("<summary className=\"cursor-pointer text-base font-semibold\">Connection settings</summary>"));
assert.ok(page.includes("canManageConnector && access") && page.includes("This access key is shown once"), "one-time key reveal kept");
assert.ok(page.includes("overflow-x-auto") && page.includes('scrollIntoView({ block: "nearest", inline: "center" })'), "mobile tab row scrolls to the active tab");
const route = readFileSync("src/app/(dashboard)/planning/tally/page.tsx", "utf8");
assert.ok(route.includes('canResolveDealer={hasAdminPermission(ctx, "dealerAlias")}') && route.includes('hasAdminPermission(ctx, "tallyConnection", "refresh")'));
assert.ok(readFileSync("src/features/tally/issues.server.ts", "utf8").includes("assertTallyPermission(ctx);"), "Issues needs Tally Connection read");
const aging2 = readFileSync("src/features/tally/tally-aging.tsx", "utf8");
assert.ok(aging2.includes("View held balances → Issues") && !aging2.includes("RecoveryDiagnosticButton"), "Aging summarises held balances; the check lives in Issues");
const review = readFileSync("src/features/tally/daybook-review.tsx", "utf8");
assert.ok(review.includes("Review a local capture") && review.includes("Read-only preview") && readFileSync("src/features/tally/daybook-sync.tsx", "utf8").includes("Sync from Tally"));
// Issues is heavy (every month's results): built only while its tab is open, no background polling, manual Refresh.
assert.ok(page.includes('enabled: view.tab === "issues"') && !/queryKey: \["tally-issues"\][\s\S]{0,200}refetchInterval/.test(page), "Issues loads only on its tab, never on a timer");
assert.ok(page.includes('"Not checked yet"'), "Overview does not start the Issues check");
const issuesUi = readFileSync("src/features/tally/tally-issues.tsx", "utf8");
assert.ok(issuesUi.includes("data-issues-refresh") && issuesUi.includes("query.refetch()") && issuesUi.includes("Last checked"), "manual Refresh with the last-checked time");
console.log("tally-tabs ok");
