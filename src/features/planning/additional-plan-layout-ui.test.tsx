/** Additional Plan layout: Dealer picker on the left, Season / Sales Officer and every action on the right, no dealer table (the real page, mocked data). No DB / browser. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";

const hooks: unknown[] = [];
let cursor = 0;
const files = [{ seasonId: "rabi", officerId: "rm", seasonName: "Rabi 2026", officerName: "Santosh Tripathi", state: "UP" }];
let detail: Record<string, unknown>;
const plan = { id: "batch1", status: "DRAFT", canEdit: true, planningType: "ADDITIONAL", dealers: [{ dealerId: "d1", dealerName: "test" }] };
const btn = (p: { children?: React.ReactNode }) => <button>{p.children}</button>;

const load = testLoader({
  react: { ...React,
    useState: (initial: unknown) => { const i = cursor++; if (!(i in hooks)) hooks[i] = typeof initial === "function" ? (initial as () => unknown)() : initial; return [hooks[i], (u: unknown) => { hooks[i] = u; }]; },
    useEffect: () => undefined, useRef: () => ({ current: null }),
  },
  "next/link": { __esModule: true, default: (p: { children?: React.ReactNode; href: string }) => <a href={p.href}>{p.children}</a> },
  "@tanstack/react-query": {
    useQuery: (o: { queryKey: unknown[]; enabled?: boolean }) => {
      if (o.enabled === false) return { data: undefined, isLoading: false };
      const data = o.queryKey[1] === "files" ? files : o.queryKey[0] === "additional-plan" ? detail : plan;
      return { data, isLoading: false, isError: false };
    },
    useQueryClient: () => ({ invalidateQueries: async () => undefined }),
    useMutation: () => ({ isPending: false, mutate: () => undefined }),
  },
  "@/lib/api-client": { api: {} },
  "@/components/layout/page-header": { PageHeader: () => null },
  "@/components/ui/button": { Button: btn },
  "@/components/ui/select": { NativeSelect: (p: { "aria-label": string; options: { label: string }[] }) => <select aria-label={p["aria-label"]}>{p.options.map(o => <option key={o.label}>{o.label}</option>)}</select> },
  "@/components/ui/dialog": { Dialog: () => null, DialogContent: () => null, DialogHeader: () => null, DialogTitle: () => null, DialogFooter: () => null },
  "@/components/ui/searchable-select": { SearchableSelect: () => null },
  "@/components/ui/skeleton": { Skeleton: () => <div>loading</div> },
  "@/features/party-planning/monthly-planning-page": { VerifyAppointmentDialog: () => null },
  "./sales-planning": { PillNavLinks: () => null },
  "./plan-grid": { PlanGrid: () => <div data-grid /> },
  "./plan-edit-context": { PlanEditProvider: (p: { children: React.ReactNode }) => <>{p.children}</>, usePlanEdit: () => ({ flush: async () => undefined, saving: false, saveStatus: {} }) },
  "./plan-actions": { PlanActions: () => <button>Submit for approval</button> },
  "./plan-history": { PlanHistory: () => null },
  "./status-badge": { StatusBadge: (p: { status: string }) => <span data-status>{p.status}</span> },
  "@/lib/utils": { formatDate: (v: string | null) => v ?? "—" },
});
const { AdditionalPlanPage } = load("src/features/planning/additional-plan-page.tsx") as { AdditionalPlanPage: React.ComponentType<{ role: Role; userId: string }> };
const render = () => { cursor = 0; hooks.length = 0; return renderToStaticMarkup(<AdditionalPlanPage role={Role.REGIONAL_MANAGER} userId="rm" />); };
const base = { unverified: [], basePlanId: "seasonal", canAdd: true, eligible: [] };

detail = { ...base, dealers: [{ dealerId: "d1", name: "test", planId: "batch1", version: 1, status: "DRAFT", approvedAt: null }] };
let html = render();
assert.ok(!html.includes("<table") && !html.includes("Submission"), "the dealer / batch table is gone");
const [left, right] = html.split('class="ml-auto');
assert.ok(left!.includes('aria-label="Dealer"') && left!.includes("test · Batch 1"), "the Dealer picker lists added dealers, on the left");
assert.ok(left!.includes("data-status") && left!.includes("DRAFT"), "the selected dealer's status sits beside the picker");
assert.ok(!left!.includes("Season / Sales Officer"), "Season / Sales Officer is no longer on the left");
for (const label of ['aria-label="Season / Sales Officer"', "Rabi 2026 · Santosh Tripathi · UP", "View Seasonal Plan", "Add Dealer", "History", "Save Draft", "Remove", "Submit for approval"]) {
  assert.ok(right!.includes(label), `${label} is in the right-hand toolbar`);
}
assert.equal(html.split("Submit for approval").length - 1, 1, "actions render once (no second action row)");
assert.ok(html.includes("data-grid"), "the first added dealer opens in the grid");

detail = { ...base, dealers: [] };
html = render();
assert.ok(html.includes("No dealers added yet") && html.includes("Add Dealer") && html.includes("Add a verified converted dealer to begin."), "empty file: same toolbar, with Add Dealer");
assert.ok(!html.includes("Submit for approval"), "no plan actions without a dealer");
console.log("Additional Plan layout: Dealer picker left, Season / Sales Officer + all actions right, no dealer table: PASS");
