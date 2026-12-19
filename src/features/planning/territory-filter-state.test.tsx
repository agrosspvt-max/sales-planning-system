/** Territory Plan filters survive the Sales ↔ Recovery flip and tab switches, and Recovery Quality shares State / Sales Officer. No DB / browser. */
import assert from "node:assert/strict";
import React from "react";
import { readFileSync } from "node:fs";
import { renderToStaticMarkup } from "react-dom/server";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { DEFAULT_RECOVERY_FILTERS, DEFAULT_SALES_FILTERS, liftedField, qualityStateFor, territoryStatesFor, type SalesFilters } from "./territory-filter-state";

// ---- 1. the lifted field behaves like useState, but the value lives in the page's store.
let store: SalesFilters = DEFAULT_SALES_FILTERS;
const setStore: React.Dispatch<React.SetStateAction<SalesFilters>> = (next) => { store = typeof next === "function" ? next(store) : next; };
// The Sales view sets its filters…
liftedField(store, setStore, "buckets")[1](["approved", "submitted"]);
liftedField(store, setStore, "categoryFilter")[1]("cat-1");
liftedField(store, setStore, "includeUnplanned")[1](v => !v);
liftedField(store, setStore, "dealerSort")[1]({ key: "actual", direction: "descending" });
// …the flip to Recovery throws the view away; coming back builds a new one from the same store.
const [buckets] = liftedField(store, setStore, "buckets");
const [category] = liftedField(store, setStore, "categoryFilter");
assert.deepEqual([[...buckets], category, store.includeUnplanned, store.dealerSort], [["approved", "submitted"], "cat-1", true, { key: "actual", direction: "descending" }], "Sales filters come back after a flip");
const before = store;
liftedField(store, setStore, "categoryFilter")[1]("cat-1");
assert.equal(store, before, "setting the same value changes nothing (no extra render / refetch)");
assert.deepEqual(DEFAULT_RECOVERY_FILTERS.buckets, ["approved", "submitted", "draft"], "Recovery keeps its own default plan statuses");
assert.deepEqual(DEFAULT_SALES_FILTERS.buckets, ["approved"], "Sales keeps its own default plan statuses");

// ---- 2. State mapping between Territory (several States) and Recovery Quality (one State or all).
assert.equal(qualityStateFor(["mp"]), "mp");
assert.equal(qualityStateFor(["mp", "cg"]), "", "several Territory States = All states in Recovery Quality");
assert.deepEqual(territoryStatesFor("cg", ["mp", "cg"], "mp"), ["cg"]);
assert.deepEqual(territoryStatesFor("", ["mp", "cg"], "mp"), ["mp", "cg"], "All states (admin) = every State");
assert.deepEqual(territoryStatesFor("", [], "mp"), ["mp"], "All states (Regional Manager) = their own State");

// ---- 3. wiring: the views read the page's filters (no view-local filter state left), and Recovery Quality stays mounted.
const page = readFileSync("src/features/planning/group-plan-page.tsx", "utf8");
const sales = page.slice(page.indexOf("function GroupSalesPlan("), page.indexOf("export function StatusFilter"));
for (const key of ["buckets", "includeUnplanned", "categoryFilter", "seasonMetrics", "productView", "planViewScope", "dealerSort", "salesComparison", "planDealerId"]) {
  assert.ok(sales.includes(`liftedField(filters, setFilters, "${key}")`), `Sales ${key} is page-owned`);
}
assert.ok(page.includes("filters={salesFilters} setFilters={setSalesFilters}") && page.includes("filters={recoveryFilters} setFilters={setRecoveryFilters}"), "the page passes each view its filters");
assert.ok(/qualityOpened && <div hidden=\{tab !== "quality"\}><RecoveryQualityView[^>]*shared=\{qualityShared\}/.test(page), "Recovery Quality stays mounted once opened, with shared State / Sales Officer");
assert.ok(page.includes('const seasonMetrics = productTab ? seasonMetricsChoice : "approved"'), "Season Metrics applies on Product Plan only (never hidden on other tabs)");
const recovery = readFileSync("src/features/planning/group-recovery-page.tsx", "utf8");
for (const key of ["monthSelection", "view", "weekNo", "buckets", "includeUnplanned"]) assert.ok(recovery.includes(`liftedField(filters, setFilters, "${key}")`), `Recovery ${key} is page-owned`);

// ---- 4. Recovery Quality in shared mode shows the Territory State / Sales Officer and reports changes back.
const report = { states: [{ id: "mp", name: "MP" }, { id: "cg", name: "CG" }], officers: [{ id: "so1", name: "Asha", stateId: "mp" }], seasons: [], rows: [], months: [], through: "2026-12-19", start: "", end: "", total: 0, page: 1, pageSize: 50 };
const load = testLoader({
  "@tanstack/react-query": { useQuery: () => ({ data: report, isLoading: false, isError: false }) },
  "@/lib/api-client": { api: {} },
  "@/components/layout/page-header": { PageHeader: () => null },
  "./dealer-tag-filter": { DealerTagFilter: () => null },
  "./quality-explanations": { QualityExplanationDialog: () => null, qualityMetricLabel: (m: string) => m, recoveryAmount: String, recoveryDays: String, recoveryMonth: String, recoveryMonthHeading: String, recoveryPercent: String },
});
const { RecoveryQualityView } = load("src/features/recovery/quality-page.tsx") as typeof import("@/features/recovery/quality-page");
const selected = (html: string, name: string) => {
  const block = html.slice(html.indexOf(`>${name}`));
  return /<option value="([^"]*)" selected=""/.exec(block.slice(0, block.indexOf("</select>")))?.[1] ?? "";
};
let html = renderToStaticMarkup(<RecoveryQualityView initialState="mp" shared={{ state: "cg", officer: "rm1", officerName: "Ravi (RM)", onStateChange: () => {}, onOfficerChange: () => {} }} />);
assert.equal(selected(html, "State"), "cg", "Recovery Quality shows the Territory State");
assert.equal(selected(html, "Sales Officer"), "rm1", "the Territory team member is selected");
assert.ok(html.includes("Ravi (RM)"), "a team member outside the officer list (e.g. an RM) is still shown by name");
html = renderToStaticMarkup(<RecoveryQualityView shared={{ state: "mp", officer: "so1", officerLocked: true, onStateChange: () => {}, onOfficerChange: () => {} }} />);
assert.ok(/<select[^>]*disabled=""[^>]*>\s*<option value="">All sales officers/.test(html), "a Sales Officer's own view keeps the officer locked");
html = renderToStaticMarkup(<RecoveryQualityView initialState="mp" />);
assert.equal(selected(html, "State"), "mp", "Reports → Recovery Quality keeps its own filters");
console.log("Territory filters: kept across flips, Season Metrics on Product Plan only, Recovery Quality shares State / Sales Officer: PASS");
