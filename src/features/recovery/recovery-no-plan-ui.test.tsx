import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";

let tab = "month", stateCall = 0;
let staged: Record<string, { plan: number; running: number }> = {};
let pending = 0;
const dealer = (dealerId: string, plan: number, noPlan = false, weeks = {}) => ({
  dealerId, dealerName: dealerId, inactive: false, tags: ["ACTIVE"], monthRecoveryPlan: plan, monthRunningRecovery: 0,
  noPlan, completed: plan > 0 || Object.keys(weeks).length > 0, weeks, noPlanReason: "CN not updated", noPlanReasonDetail: null,
  outstanding: 1000, overdue: 1000, due: 0, running: 0, outstandingTillDate: 1000, runningTillDate: 0,
  srCr: 0, liveRecovery: 0, actualRunningRecovery: 0, dueByWeek: {}, prevAging: null,
  lastPaymentDate: null, lastPaymentAmount: null, cnRequestStatus: null,
});
const detail = {
  id: "plan", status: "DRAFT", officerId: "so", officerName: "SO", seasonName: "Rabi 2026", monthName: "November",
  cutoffDate: "2026-11-20", monthEditable: true, weekEditable: true, weeklyEditEnabled: true, weekCount: 4,
  businessWeek: 3, weekLocks: [], lastRefresh: null, dueValidation: false, dealers: [
    dealer("monthly", 50, true),
    dealer("weekly", 0, true, { 1: { weekRecoveryPlan: 25, weekRunningRecovery: 0 } }),
    dealer("empty", 0), dealer("skipped", 0, true),
  ],
};
let monthList: object[] = [];
const nothing = () => null;
const load = testLoader({
  react: { ...React, useState: (initial: unknown) => { const state = React.useState(initial); return stateCall++ === 0 ? [tab, () => {}] : state; } },
  "next/navigation": { useRouter: () => ({ push: nothing }) },
  "@tanstack/react-query": {
    useQuery: ({ queryKey }: { queryKey: string[] }) => ({ data: queryKey[0] === "recovery-workspace-months" ? monthList : detail, isLoading: false }),
    useQueryClient: () => ({ invalidateQueries: () => {}, setQueryData: () => {} }),
    useMutation: () => ({ isPending: false, mutate: () => {}, reset: () => {} }),
  },
  "@/lib/api-client": { api: {} },
  "@/features/planning/use-autosave-map": { useAutosaveMap: (seed: object) => ({ values: { ...seed, ...staged }, saving: false, pending, update: () => {}, flush: async () => {} }) },
  "@/features/labels/label-ui": { useLabel: (k: string) => k, Th: ({ labelKey }: { labelKey: string }) => <th>{labelKey}</th>, LabelSectionHeaderRow: nothing },
  "@/features/dealers/dealer-name-ui": { DealerName: ({ name }: { name: string }) => <>{name}</> },
  "@/features/dealers/dealer-table-ui": { DealerTableBody: ({ children }: { children: React.ReactNode }) => <tbody>{children}</tbody> },
  "@/components/layout/workspace-header": { WorkspaceHeader: nothing },
  "./recovery-actions": { RecoveryActions: nothing },
  "./recovery-history": { RecoveryHistory: nothing },
  "@/features/planning/admin-edit-ui": { AdminEditBar: nothing, EditPlanButton: nothing, ChangeReviewDialog: nothing },
  "@/features/cn-requests/cn-requests-page": { CreateRequestDialog: nothing },
});
const { RecoveryWorkspace } = load<typeof import("./recovery-workspace")>("src/features/recovery/recovery-workspace.tsx");
const render = () => { stateCall = 0; return renderToStaticMarkup(<RecoveryWorkspace id="plan" role={Role.SALES_OFFICER} userId="so" />); };
const row = (html: string, id: string) => html.match(new RegExp(`<tr[^>]*data-dealer-id="${id}"[\\s\\S]*?</tr>`))?.[0] ?? "";
const noPlanDisabled = (html: string) => /<button[^>]*aria-label="Mark No Plan"[^>]*disabled/.test(html);

let html = render();
assert(html.includes("2 Completed") && html.includes("1 No Plan") && html.includes("1 Remaining"), "progress counts value-filled rows once, even with legacy flags");
for (const id of ["monthly", "weekly"]) {
  assert(noPlanDisabled(row(html, id)), "monthly and weekly amounts disable No Plan");
  assert(!row(html, id).includes("opacity-60"), "filled rows are not shown as skipped");
}
assert(!noPlanDisabled(row(html, "empty")), "an empty dealer may still choose No Plan");
assert(row(html, "skipped").includes("Undo"), "empty skipped dealers retain Undo");
staged = { empty: { plan: 15, running: 0 } };
html = render();
assert(noPlanDisabled(row(html, "empty")), "unsaved typed values disable No Plan immediately");
staged = {};
pending = 1;
assert(noPlanDisabled(row(render(), "empty")), "No Plan waits for pending saves");
pending = 0;
tab = "week";
html = render();
assert(!row(html, "monthly").includes("opacity-60") && !row(html, "weekly").includes("opacity-60"), "Week View also prioritizes existing plans");
tab = "month";
{
  // Locked (submitted / approved) plan: the Action column stays, No Plan is read-only.
  Object.assign(detail, { monthEditable: false });
  const locked = render();
  assert.equal(locked.match(/<th>recovery\.actionColumn<\/th>/g)?.length, 1, "one Action column header");
  assert.ok(row(locked, "skipped").includes("data-no-plan-badge") && row(locked, "skipped").includes("col.noPlan"), "a No Plan dealer shows a read-only No Plan badge");
  assert.ok(!row(locked, "skipped").includes("Undo"), "No Plan cannot be undone on a locked plan");
  assert.ok(noPlanDisabled(row(locked, "empty")), "No Plan is disabled on a locked plan");
  assert.ok(row(locked, "empty").includes("recovery.requestCn"), "Request CN sits in the same Action cell");
  Object.assign(detail, { monthEditable: true });
}
{
  // Month filter: every month in calendar order; season months without a plan are listed but disabled.
  monthList = [
    { id: "p-oct", officerId: "so", monthName: "October", seasonName: "Rabi 2026", seasonMonthId: "m-oct", monthSort: 10, status: "APPROVED" },
    { id: "p-other", officerId: "someone-else", monthName: "August", seasonName: "Rabi 2026", seasonMonthId: "m-aug", monthSort: 8, status: "APPROVED" },
    { id: "p-sep", officerId: "so", monthName: "September", seasonName: "Rabi 2026", seasonMonthId: "m-sep", monthSort: 9, status: "APPROVED" },
  ];
  Object.assign(detail, { seasonMonthId: "m-nov", monthSort: 11, seasonMonths: [
    { id: "m-dec", name: "December", sort: 12 }, { id: "m-sep", name: "September", sort: 9 },
    { id: "m-nov", name: "November", sort: 11 }, { id: "m-oct", name: "October", sort: 10 },
  ] });
  const html = render();
  const select = html.slice(html.indexOf("Month<select"), html.indexOf("</select>", html.indexOf("Month<select")));
  const options = [...select.matchAll(/<option([^>]*)>([^<]*)<\/option>/g)].map(([, attrs, text]) => ({ text, disabled: attrs.includes("disabled") }));
  assert.deepEqual(options.map(({ text }) => text), [
    "September · Rabi 2026", "October · Rabi 2026", "November · Rabi 2026", "December · Rabi 2026 — no plan",
  ], "months are listed in calendar order, other officers' plans excluded");
  assert.deepEqual(options.map(({ disabled }) => disabled), [false, false, false, true], "a month without a plan cannot be chosen");
  monthList = [];
}
{
  // Week View Results: This Week's Recovery (receipts in the selected week) sits right before Pending Recovery,
  // and Pending = this week's plan − this week's recovery, never below 0.
  const saved = detail.dealers;
  Object.assign(detail, { currentWeek: 2, dealers: [
    { ...dealer("short", 0, false, { 2: { weekRecoveryPlan: 100, weekRunningRecovery: 20 } }), receiptsByWeek: { 1: 500, 2: 70 } },
    { ...dealer("over", 0, false, { 2: { weekRecoveryPlan: 40, weekRunningRecovery: 0 } }), receiptsByWeek: { 2: 90 } },
    dealer("none", 0, false, { 2: { weekRecoveryPlan: 30, weekRunningRecovery: 0 } }),
  ] });
  tab = "week";
  const week = render();
  const heads = [...week.matchAll(/<th>(recovery\.[A-Za-z]+)<\/th>/g)].map(([, key]) => key);
  assert.deepEqual(heads.slice(-3), ["recovery.thisWeekTotal", "recovery.thisWeekRecovery", "recovery.weekPending"], "This Week's Recovery comes right before Pending Recovery");
  assert.ok(!heads.includes("recovery.diff"), "the old month-balance Diff column is gone from Week View");
  const lastCells = (html: string, count: number) => [...html.matchAll(/<td[^>]*>([^<]*)<\/td>/g)].map(([, text]) => text).slice(-count);
  assert.deepEqual(lastCells(row(week, "short"), 3), ["120", "70", "50"], "only Week 2 receipts count; pending = 120 − 70");
  assert.deepEqual(lastCells(row(week, "over"), 3), ["40", "90", "0"], "collecting more than planned never shows a negative pending");
  assert.deepEqual(lastCells(row(week, "none"), 3), ["30", "0", "30"], "no receipts → the whole week's plan is pending");
  const foot = week.slice(week.indexOf("<tfoot"));
  assert.deepEqual(lastCells(foot, 3), ["190", "160", "80"], "totals add each dealer's pending, not plan − recovery overall");
  Object.assign(detail, { dealers: saved });
  tab = "month";
}
console.log("recovery-no-plan-ui.test.tsx — all assertions passed");

for (const view of ["month", "week"]) {
  tab = view;
  const markup = render();
  assert.ok(markup.includes("Dealer Tag") && markup.includes("Defaulter"));
  assert.ok(markup.includes("Month<select"));
  for (const heading of ["currentOutstanding", "outstandingTillDate", "actualRunningRecovery"]) {
    assert.equal(markup.includes(`<th>recovery.${heading}</th>`), view === "month");
  }
  assert.ok(!markup.includes("<th>recovery.runningOsTillDate</th>"), "Running O/S Till Date is not shown");
}
