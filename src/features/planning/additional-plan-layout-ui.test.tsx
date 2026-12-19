/** Additional Plan layout: Dealer · Add Dealer · Remove on the left; autosave · Submit · Season / Sales Officer (right end) on the right; no table, History, View Seasonal Plan or Save Draft (the real page, mocked data). No DB / browser. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { DEFAULT_LABELS, labelMeta, type LabelKey } from "@/features/labels/labels";

const hooks: unknown[] = [];
const overrides: Record<string, string> = {};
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
  "@/components/ui/select": { NativeSelect: (p: { "aria-label": string; className?: string; options: { label: string }[] }) => <select aria-label={p["aria-label"]} className={p.className}>{p.options.map(o => <option key={o.label}>{o.label}</option>)}</select> },
  "@/components/ui/dialog": { Dialog: () => null, DialogContent: () => null, DialogHeader: () => null, DialogTitle: () => null, DialogFooter: () => null },
  "@/components/ui/searchable-select": { SearchableSelect: () => null },
  "@/components/ui/skeleton": { Skeleton: () => <div>loading</div> },
  "@/features/party-planning/monthly-planning-page": { VerifyAppointmentDialog: () => null },
  "./sales-planning": { PillNavLinks: () => null },
  "./plan-grid": { PlanGrid: (p: { hideControls?: boolean }) => <div data-grid data-hide-controls={String(!!p.hideControls)} /> },
  "./plan-edit-context": { PlanEditProvider: (p: { children: React.ReactNode }) => <>{p.children}</>, usePlanEdit: () => ({ flush: async () => undefined, saving: false, saveStatus: { failed: false, error: null, pending: 0 }, lastSaved: "2026-12-19T07:30:10Z" }) },
  "./autosave-status": { AutosaveStatus: (p: { savedText: string }) => <span data-autosave>{p.savedText}</span> },
  "@/features/labels/label-ui": { useLabel: (k: string) => overrides[k] ?? (DEFAULT_LABELS as Record<string, string>)[k] ?? k },
  "./plan-actions": { PlanActions: () => <button>Submit for approval</button> },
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
assert.ok(!html.includes("Dealer:"), "no 'Dealer:' text before the picker");
const order = ['aria-label="Dealer"', "Add Dealer", "Remove"].map(t => left!.indexOf(t));
assert.ok(order.every((n, i) => n >= 0 && (i === 0 || n > order[i - 1]!)), "left: Dealer picker → Add Dealer → Remove");
assert.ok(left!.includes("data-status") && left!.includes("DRAFT"), "the selected dealer's status sits beside the picker");
assert.ok(!left!.includes("Season / Sales Officer"), "Season / Sales Officer is no longer on the left");
const rightOrder = ["data-autosave", "Submit for approval", 'aria-label="Season / Sales Officer"'].map(t => right!.indexOf(t));
assert.ok(rightOrder.every((n, i) => n >= 0 && (i === 0 || n > rightOrder[i - 1]!)), "right: autosave → Submit → Season / Sales Officer at the right end");
assert.ok(right!.includes("Rabi 2026 · Santosh Tripathi · UP") && /class="[^"]*w-44/.test(right!), "the Season / Sales Officer dropdown is compact");
for (const gone of ["View Seasonal Plan", "History", "Save Draft"]) assert.ok(!html.includes(gone), `${gone} is removed`);
assert.ok(html.includes('data-hide-controls="true"'), "the grid's own autosave row is hidden (shown in the toolbar instead)");
assert.equal(html.split("Submit for approval").length - 1, 1, "actions render once (no second action row)");
assert.ok(html.includes("data-grid"), "the first added dealer opens in the grid");

detail = { ...base, dealers: [] };
html = render();
assert.ok(html.includes("No dealers added yet") && html.includes("Add Dealer") && html.includes("Add a verified converted dealer to begin."), "empty file: same toolbar, with Add Dealer");
assert.ok(html.split('class="ml-auto')[1]!.includes('aria-label="Season / Sales Officer"'), "empty file: Season / Sales Officer still at the right");
assert.ok(!html.includes("Submit for approval"), "no plan actions without a dealer");
// Every wording comes from Labels: an edit made in Labels shows on the page.
detail = { ...base, dealers: [{ dealerId: "d1", name: "test", planId: "batch1", version: 1, status: "DRAFT", approvedAt: null }] };
Object.assign(overrides, { "sales_planning.additional.action.add_dealer": "New Dealer", "sales_planning.additional.action.remove": "Delete", "sales_planning.additional.field.batch": "Lot {n}" });
html = render();
assert.ok(html.includes("New Dealer") && html.includes("Delete") && html.includes("test · Lot 1") && !html.includes("Add Dealer"), "Labels edits apply to the Additional Plan");
for (const k of Object.keys(overrides)) assert.equal(labelMeta(k as LabelKey).module, "Additional Plan", `${k} is listed under Additional Plan in Labels`);
assert.equal(labelMeta("sales_planning.nav.additional").group, "Navigation / Flip Buttons");
console.log("Additional Plan layout: Dealer · Add Dealer · Remove | autosave · Submit · Season (compact, right end): PASS");
