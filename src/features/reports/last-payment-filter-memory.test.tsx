/** Last Payment Report: selections survive switching Last Payment ↔ Billing Exception tabs, and pruned selections are named (never silently dropped). No DB / browser. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { DEFAULT_LABELS } from "@/features/labels/labels";
import { droppedReportFilters } from "@/lib/last-payment-report";
import type { ReportMemory } from "./last-payment-report-page";

// ---- 1. what the server left out of the selection (in the report's filter-key order)
assert.deepEqual(droppedReportFilters({ state: ["MP"], officer: ["a", "b"], party: ["d1"] }, { state: ["MP"], officer: ["a"] }), [{ key: "party", value: "d1" }, { key: "officer", value: "b" }]);
assert.deepEqual(droppedReportFilters({ state: ["MP"] }, { state: ["MP"] }), []);

// ---- 2. the rendered page reads the remembered selections when a tab is (re)built
const EMPTY_OPTIONS = { party: [], status: [], state: [], territory: [], officer: [], billing: [], authBy: [] };
let memory: ReportMemory = { views: {} };
let main = "last-payment";
let optionsData: unknown;
const requests: string[] = [];
const load = testLoader({
  "@/features/labels/label-ui": { useLabel: (key: string) => (DEFAULT_LABELS as Record<string, string>)[key] ?? key },
  react: { ...React,
    useState: (initial: unknown) => [initial === "last-payment" ? main : initial, () => {}],
    useRef: (initial: unknown) => (initial && typeof initial === "object" && "views" in (initial as object) ? { current: memory } : { current: initial }),
  },
  "next/navigation": { useSearchParams: () => new URLSearchParams("") },
  "@tanstack/react-query": {
    keepPreviousData: {},
    useQuery: ({ queryKey, queryFn }: { queryKey: unknown[]; queryFn: () => unknown }) => {
      void queryFn();
      const served = { items: [], total: 0, page: 1, pageSize: 50, totalPages: 1, options: EMPTY_OPTIONS, appliedFilters: undefined, lastUpdate: null };
      return { data: String(queryKey[0]).endsWith("options") ? optionsData : served, isLoading: false, isFetching: false, isPlaceholderData: false, error: null };
    },
    useMutation: () => ({ mutate: () => {}, isPending: false }),
  },
  "@/lib/api-client": { api: { get: async (url: string) => { if (!url.includes("optionsOnly")) requests.push(url); return {}; }, post: async () => ({}) } },
  "@/components/layout/page-header": { PageHeader: ({ title }: { title: string }) => <h1>{title}</h1> },
  "@/features/dealers/dealer-name-ui": { DealerName: ({ name }: { name: string }) => <>{name}</>, useDealerMarkers: () => ({}) },
  "@/features/dealers/dealer-table-ui": { DealerTableBody: ({ children }: { children: React.ReactNode }) => <tbody>{children}</tbody> },
  "@/features/accounts/permission-ui": { useAdminPermission: () => true, useCanCreateBillingException: () => true },
});
const { LastPaymentReportPage } = load<typeof import("./last-payment-report-page")>("src/features/reports/last-payment-report-page.tsx");
const draw = () => { requests.length = 0; return renderToStaticMarkup(<LastPaymentReportPage />); };

// Selections made on Last Payment, then the user opens Billing Exception: the new tab starts from them.
memory = {
  shared: { search: "alp", appliedSearch: "alp", filters: { state: ["MP"], officer: ["arjun"] }, aging: { operator: "gt", value: 30 } as never },
  views: { "last-payment": { sort: "days_asc", page: 3, bucket: null } },
};
optionsData = undefined;
let html = draw();
assert.ok(html.includes('value="alp"'), "the search box keeps its text");
assert.ok(html.includes("State (1)") && html.includes("Sales Officer (1)"), "column filters keep their selections");
assert.ok(html.includes('aria-sort="ascending"'), "this tab's own Days sort is remembered");
let url = new URL(requests[0]!, "http://x");
assert.deepEqual([url.searchParams.get("search"), url.searchParams.getAll("state"), url.searchParams.getAll("officer"), url.searchParams.get("page")], ["alp", ["MP"], ["arjun"], "3"], "the request carries the remembered selections and page");
main = "billing-exception";
html = draw();
url = new URL(requests[0]!, "http://x");
assert.ok(url.pathname.includes("billing-exceptions") && url.searchParams.get("search") === "alp" && url.searchParams.getAll("officer")[0] === "arjun", "Billing Exception opens with the same search and filters");
assert.ok(html.includes('aria-sort="descending"'), "a tab never opened before uses its own default sort");

// ---- 3. a selection this tab cannot apply is named, and kept for the other tabs (not removed)
optionsData = { options: { ...EMPTY_OPTIONS, officer: [{ value: "arjun", label: "Arjun Yadav" }] }, appliedFilters: { state: ["MP"] } };
html = draw();
assert.ok(html.includes('data-testid="filters-not-applied"') && html.includes("Sales Officer: Arjun Yadav"), "the not-applied note names the column and the choice");
assert.ok(html.includes("Sales Officer (1)"), "the selection itself is kept");
optionsData = { options: EMPTY_OPTIONS, appliedFilters: { state: ["MP"], officer: ["arjun"] } };
assert.ok(!draw().includes("filters-not-applied"), "no note when everything applies");
console.log("Last Payment Report: selections kept across tabs; pruned selections are named, not silently dropped: PASS");
