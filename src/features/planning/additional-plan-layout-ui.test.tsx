/** Additional Plan screens (real components, mocked data): the request list, the create dialog's order, and what a request shows. No DB / browser. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { Role } from "@prisma/client";
import { testLoader } from "@/features/dealer-tags/test-loader";
import { DEFAULT_LABELS, labelMeta, type LabelKey } from "@/features/labels/labels";

const overrides: Record<string, string> = {};
let preset: unknown[] = [], cursor = 0;
let data: Record<string, unknown> = {};
let edit: Record<string, unknown> = {};
const pass = (p: { children?: React.ReactNode }) => <>{p.children}</>;
const load = testLoader({
  // `preset` answers the component's useState calls in order (undefined = its own initial value).
  react: { ...React, useState: (initial: unknown) => { const v = preset[cursor++]; return [v !== undefined ? v : typeof initial === "function" ? (initial as () => unknown)() : initial, () => undefined]; }, useEffect: () => undefined, useRef: () => ({ current: null }), useMemo: (f: () => unknown) => f() },
  "next/link": { __esModule: true, default: (p: { children?: React.ReactNode; href: string }) => <a href={p.href}>{p.children}</a>, useLinkStatus: () => ({ pending: false }) },
  "next/navigation": { useRouter: () => ({ push: () => undefined, replace: () => undefined }) },
  "@tanstack/react-query": { useQuery: (o: { queryKey: unknown[]; enabled?: boolean }) => ({ data: o.enabled === false ? undefined : data[String(o.queryKey[1])], isLoading: false, isError: false, refetch: async () => undefined }), useQueryClient: () => ({ invalidateQueries: async () => undefined }), useMutation: () => ({ isPending: false, mutate: () => undefined, reset: () => undefined }) },
  "@/lib/api-client": { api: {} }, "@/lib/use-categories": { useCategories: () => [] },
  "@/components/layout/page-header": { PageHeader: (p: { title: string }) => <h1>{p.title}</h1> },
  "@/components/layout/workspace-header": { WorkspaceHeader: (p: { title: React.ReactNode; status: React.ReactNode; backTo: string }) => <header data-back={p.backTo}>{p.title}{p.status}</header> },
  "@/components/ui/button": { Button: (p: { children?: React.ReactNode; disabled?: boolean }) => <button disabled={p.disabled}>{p.children}</button> },
  "@/components/ui/dialog": { Dialog: pass, DialogContent: pass, DialogHeader: pass, DialogTitle: pass, DialogFooter: pass },
  "@/components/ui/searchable-select": { SearchableSelect: (p: { ariaLabel: string; options: { label: string }[] }) => <div data-picker={p.ariaLabel}>{p.options.map(o => o.label).join("|")}</div> },
  "@/components/ui/select": { NativeSelect: (p: { "aria-label": string; options: { label: string }[] }) => <select aria-label={p["aria-label"]}>{p.options.map(o => <option key={o.label}>{o.label}</option>)}</select> },
  "@/components/ui/product-name": { ProductName: (p: { name: string; children?: React.ReactNode }) => <span>{p.name}{p.children}</span> },
  "@/features/party-planning/monthly-planning-page": { VerifyAppointmentDialog: () => null },
  "@/features/labels/label-ui": { useLabel: (k: string) => overrides[k] ?? (DEFAULT_LABELS as Record<string, string>)[k] ?? k, Th: (p: { labelKey: string }) => <th>{(DEFAULT_LABELS as Record<string, string>)[p.labelKey]}</th>,
    LabelSectionHeaderRow: (p: { sections: { labelKey: string; span: number }[] }) => <tr data-sections>{p.sections.map(s => <th key={s.labelKey} colSpan={s.span}>{(DEFAULT_LABELS as Record<string, string>)[s.labelKey]}</th>)}</tr> },
  "./sales-planning": { PillNavLinks: () => null }, "./plan-column-filter-header": { PlanColumnHeader: (p: { label: string }) => <th>{p.label}</th> },
  "./plan-actions": { PlanActions: () => <button>Submit for approval</button> }, "./plan-history": { PlanHistory: (p: { timelineOnly?: boolean }) => <div data-history={String(p.timelineOnly)} /> },
  "./plan-edit-context": { PlanEditProvider: pass, usePlanEdit: () => edit },
});
const { AdditionalPlanPage, CreateRequestDialog } = load("src/features/planning/additional-plan-page.tsx") as { AdditionalPlanPage: React.ComponentType<{ role: Role; userId: string; initialTab?: string }>; CreateRequestDialog: React.ComponentType<{ onClose: () => void }> };
const { AdditionalRequestView } = load("src/features/planning/additional-request-view.tsx") as { AdditionalRequestView: React.ComponentType<{ detail: unknown; role: Role; userId: string }> };
const { AdditionalRequestGrid } = load("src/features/planning/additional-request-grid.tsx") as { AdditionalRequestGrid: React.ComponentType<{ dealerId: string }> };
const { AdditionInput } = load("src/features/planning/addition-input.tsx") as { AdditionInput: React.ComponentType<Record<string, unknown>> };
const render = (el: React.ReactElement, states: unknown[] = []) => { cursor = 0; preset = states; return renderToStaticMarkup(el); };
const text = (html: string) => html.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ");

/* ---- 1. the list ---- */
const row = (id: string, status: string, over = {}) => ({ id, version: 1, status, seasonId: "rabi", seasonOpen: true, seasonName: "Rabi 2026", officerId: "so", officerName: "Asha", state: "UP", dealerType: "EXISTING", planType: "MONTHLY", monthName: "December", dealers: [{ id: "d", name: `Dealer ${id}` }], lastSavedAt: null, submittedAt: null, approvedAt: null, updatedAt: null, ...over });
data = { list: [row("a", "DRAFT"), row("b", "RETURNED"), row("c", "REJECTED"), row("d", "PENDING_RM"), row("e", "PENDING_ADMIN"), row("f", "APPROVED", { dealerType: "NEW", planType: "SEASONAL", monthName: null, approvedAt: "2026-12-20T00:00:00Z" })] };
const page = (tab: string, role: Role = Role.SALES_OFFICER, userId = "so") => render(<AdditionalPlanPage role={role} userId={userId} initialTab={tab} />);
const draft = text(page("draft")), sent = text(page("submitted")), done = text(page("approved"));
assert.match(draft, /Draft \( ?3 ?\).*Submitted \( ?2 ?\).*Approved \( ?1 ?\)/, "three status tabs in place of Seasonal, Monthly and Yearly");
for (const s of ["Dealer a", "Dealer b", "Dealer c", "Returned", "Rejected", "Existing Dealer", "Monthly Plan", "December", "Rabi 2026"]) assert.ok(draft.includes(s), `Draft shows ${s}`);
assert.ok(!draft.includes("Dealer d") && !draft.includes("Dealer f"));
assert.ok(sent.includes("Pending RM") && sent.includes("Pending Super Admin") && !sent.includes("Dealer a"), "Submitted says which approval is pending");
assert.ok(done.includes("Approved on") && done.includes("New Dealer") && done.includes("Seasonal Plan") && done.includes("2026"), "Approved says what and when");
assert.ok(page("draft").includes('href="/planning/a"'), "a request opens on its own page; the list has no editor");
assert.ok(draft.includes("Create New Plan") && !text(page("draft", Role.SUPER_ADMIN, "x")).includes("Create New Plan"), "only a plan owner creates requests");
const rmView = text(page("draft", Role.REGIONAL_MANAGER, "rm"));
assert.ok(rmView.includes("My Requests") && rmView.includes("Team Requests") && rmView.includes("Create New Plan"));

// A closed season's requests are kept, behind a season choice that only appears when there are any.
assert.ok(!page("approved").includes('aria-label="Season"'));
data = { list: [...(data.list as object[]), row("old", "APPROVED", { seasonId: "kharif", seasonName: "Kharif 2026", seasonOpen: false })] };
const withClosed = page("approved");
assert.ok(withClosed.includes("<option>Open seasons</option><option>Kharif 2026 (closed)</option>") && !withClosed.includes("Dealer old") && /Approved \( ?1 ?\)/.test(text(withClosed)));

/* ---- 2. creating: one question after another ---- */
const months = [{ id: "o", name: "October", state: "CLOSED" }, { id: "n", name: "November", state: "NOT_APPROVED" }, { id: "d", name: "December", state: "AVAILABLE" }, { id: "f", name: "February", state: "NO_PLAN" }];
data = { options: { seasons: [{ id: "rabi", name: "Rabi 2026", months, both: true }] } };
const dialog = (states: unknown[] = []) => render(<CreateRequestDialog onClose={() => undefined} />, states);
assert.ok(text(dialog()).includes("Dealer type") && !dialog().includes('aria-label="Season"'));
assert.ok(dialog(["NEW"]).includes('aria-label="Season"') && !dialog(["NEW"]).includes("Plan type"));
assert.ok(dialog(["NEW", "rabi"]).includes("Plan type") && !dialog(["NEW", "rabi"]).includes('aria-label="Month"'));
const monthly = dialog(["NEW", "rabi", "MONTHLY"]);
assert.ok(monthly.includes("<option>December</option>") && !/<option>(October|November|February)/.test(monthly), "only months that are open and approved are offered");
const canContinue = (html: string) => /<button>Continue/.test(html);
const box = (html: string) => html.match(/<input type="checkbox"[^>]*>/)?.[0] ?? "";
assert.ok(text(monthly).includes("Also add to the season target") && box(monthly) && !/checked|disabled/.test(box(monthly)), "offered with a month, and off unless chosen");
assert.ok(box(dialog(["NEW", "rabi", "MONTHLY", "d", true])).includes("checked") && !box(dialog(["NEW", "rabi", "SEASONAL"])));
data = { options: { seasons: [{ id: "rabi", name: "Rabi 2026", months, both: false }] } };
const units = dialog(["NEW", "rabi", "MONTHLY", "d", true]);
assert.ok(box(units).includes("disabled") && !box(units).includes("checked") && text(units).includes("different units"), "a season with two units explains why not");
data = { options: { seasons: [{ id: "rabi", name: "Rabi 2026", months, both: true }] } };
assert.ok(!canContinue(monthly) && canContinue(dialog(["NEW", "rabi", "MONTHLY", "d"])) && canContinue(dialog(["EXISTING", "rabi", "SEASONAL"])));
data = { options: { seasons: [{ id: "rabi", name: "Rabi 2026", months: months.filter(m => m.id !== "d") }] } };
const none = dialog(["EXISTING", "rabi", "MONTHLY"]);
assert.ok(!none.includes('type="checkbox"'), "no month, nothing to add the season target to");
for (const s of ["October: closed", "November: Monthly Plan not approved", "February: no Monthly Plan created"]) assert.ok(text(none).includes(s), s);
assert.ok(!canContinue(none), "no month, no monthly request");
data = { options: { seasons: [] } };
assert.ok(text(dialog(["NEW"])).includes("active, approved Seasonal Plan"));

/* ---- 3. a request: 30 + 10 = 40 for the officer and the approver ---- */
const month = { seasonTarget: 100, plannedAllMonths: 50, seasonSales: 7, monthSales: 6 };
const lineOf = (productId: string, productName: string, current: number, inputValue: number) => ({ productId, productName, technicalName: "", rate: 90, nbvPercent: 0.5, inputMode: "TOTAL_QUANTITY", inputValue, packs: {}, approved: { current, packs: {}, month } });
const detail = (over: Record<string, unknown> = {}, additional: Record<string, unknown> = {}) => ({ id: "r", status: "DRAFT", canEdit: true, planningType: "ADDITIONAL", seasonOpen: true, seasonName: "Rabi 2026", officerName: "Asha", seasonalMode: "TOTAL_QUANTITY",
  dealers: [{ dealerId: "d1", dealerName: "Old Dealer", lines: [lineOf("p1", "Alpha", 30, 10), lineOf("p2", "Beta", 0, 4), lineOf("p3", "Gamma", 20, 0), lineOf("p4", "Delta", 0, 0)] }],
  additional: { dealerType: "EXISTING", planType: "MONTHLY", monthName: "December", issues: [], approvedAt: null, decision: null, ...additional }, ...over });
type D = ReturnType<typeof detail>;
const mount = (d: D) => { const input = (_: string, p: string) => d.dealers[0]!.lines.find(l => l.productId === p)!.inputValue;
  edit = { detail: d, mode: "TOTAL_QUANTITY", packMode: false, packColumns: [], editable: d.canEdit, setPack: () => undefined, setValue: () => undefined, cellAt: (a: string, p: string) => ({ packs: {}, value: input(a, p) }), cellInput: input, flush: async () => undefined, saving: false, saveStatus: { failed: false, error: null, pending: 0 }, lastSaved: "2026-12-21T07:30:10Z" }; return d; };
mount(detail());
const grid = render(<AdditionalRequestGrid dealerId="d1" />);
const cellsOf = (html: string, product: string) => [...html.split("<tr").find(r => r.includes(`>${product}`) && r.includes("<td"))!.matchAll(/<td[^>]*>(.*?)<\/td>/g)].map(m => (/value="(\d+)"/.exec(m[1]!)?.[1]) ?? m[1]!.replace(/<[^>]+>/g, ""));
const alpha = cellsOf(grid, "Alpha");
assert.deepEqual([alpha[1], alpha[4], alpha[7]], ["30", "10", "40"], "Current approved · Requested addition · Total after approval");
assert.deepEqual(alpha.slice(-5), ["100", "50", "50", "7", "6"], "the season target, planned, remaining and sales beside it");
assert.ok(text(grid).includes("Current Approved") && text(grid).includes("Requested Addition") && text(grid).includes("Total After Approval"));
assert.deepEqual([cellsOf(grid, "Beta")[1], cellsOf(grid, "Beta")[7]], ["0", "4"], "a new product starts from zero");
assert.ok(cellsOf(grid, "Beta")[0]!.includes("New product") && !cellsOf(grid, "Alpha")[0]!.includes("New product"));
assert.ok(grid.includes("Gamma") && !grid.includes("Delta") && text(grid).includes("Add another product (1)"), "planned products stay in view; the rest of the catalogue opens on request");
const columnCount = [...grid.matchAll(/colSpan="(\d+)"|colspan="(\d+)"/g)].slice(0, 4).reduce((n, m) => n + Number(m[1] ?? m[2]), 1);
assert.equal(alpha.length, columnCount, "the section headings line up with the columns");
mount(detail({ canEdit: false, status: "PENDING_ADMIN" }));
const review = render(<AdditionalRequestGrid dealerId="d1" />);
assert.deepEqual(cellsOf(review, "Alpha"), alpha, "the approver sees the officer's figures");
assert.ok(!review.includes("Gamma") && text(review).includes("Show products without an addition (2)") && !/<input(?![^>]*disabled)/.test(review), "a reviewer sees what is asked for, read-only");

// An approved request holds no season / sales context: the columns go, rather than reading as zero.
const kept = detail({ canEdit: false, status: "APPROVED" });
for (const l of kept.dealers[0]!.lines) l.approved = { ...l.approved, month: undefined as never };
mount(kept);
const history = render(<AdditionalRequestGrid dealerId="d1" />);
assert.ok(!text(history).includes("Season And Sales") && cellsOf(history, "Alpha").length === 10);
assert.deepEqual([1, 4, 7].map(i => cellsOf(history, "Alpha")[i]), ["30", "10", "40"]);

// Old Total is the second column, beside the product, whatever the season is planned in; the inputs say what they do.
const headings = (html: string) => [...html.split("data-sections")[1]!.split("</tr>")[1]!.matchAll(/<th[^>]*>(.*?)<\/th>/g)].map(m => m[1]);
const gridIn = (mode: string, over: Record<string, unknown> = {}) => { const d = detail(); mount(d); edit = { ...edit, mode, ...over }; return render(<AdditionalRequestGrid dealerId="d1" />); };
for (const [mode, inputName, second] of [["TOTAL_QUANTITY", "Quantity to Add", "30"], ["AMOUNT", "Amount to Add", "30"], ["NBV", "NBV to Add", "30"]] as const) {
  const html = gridIn(mode);
  assert.deepEqual(headings(html).slice(0, 2), ["Product", "Old Total"], mode);
  assert.ok(cellsOf(html, "Alpha")[1]!.endsWith(second), `${mode}: ${cellsOf(html, "Alpha")[1]}`);
  assert.ok(headings(html).includes(inputName) && html.includes(`aria-label="${inputName}: Alpha"`), mode);
  assert.equal(cellsOf(html, "Alpha").length, headings(html).length, `${mode}: every value sits under its heading`);
}
assert.equal(cellsOf(gridIn("TOTAL_QUANTITY"), "Beta")[1], "0", "0 when nothing is approved");
const packs = gridIn("PACK_SIZE", { packMode: true, packColumns: [{ id: "s", name: "250 ml" }, { id: "l", name: "1 L" }] });
assert.deepEqual(headings(packs).slice(0, 6), ["Product", "Old Total", "Amount", "NBV", "250 ml", "1 L"]);
assert.ok(text(packs).includes("Quantity to Add") && packs.includes('aria-label="Quantity to Add: Alpha 250 ml"'));
assert.equal(cellsOf(packs, "Alpha").length, headings(packs).length);
const other = detail(); other.dealers[0]!.lines[0]!.approved.current = null as never; mount(other);
const noUnit = render(<AdditionalRequestGrid dealerId="d1" />);
assert.deepEqual([cellsOf(noUnit, "Alpha")[1], cellsOf(noUnit, "Alpha")[7], cellsOf(noUnit, "Dealer Total")[1]], ["—", "—", "—"], "an approved target without a quantity never reads as 0");
const input = (states: unknown[]) => render(<AdditionInput label="Quantity to Add: Alpha" value={7} whole disabled={false} negativeText="Cannot be negative" onValue={() => undefined} />, states);
assert.ok(input(["-5", true]).includes("Cannot be negative") && input(["-5", true]).includes('aria-invalid="true"'));
assert.ok(input([]).includes('value="7"') && !input([]).includes("Cannot be negative"));

/* ---- 4. the page around it ---- */
data = { dealers: [{ id: "d1", name: "Old Dealer" }, { id: "d2", name: "Another" }] };
const view = (d: D) => render(<AdditionalRequestView detail={mount(d)} role={Role.SALES_OFFICER} userId="so" />);
const existing = view(detail());
assert.ok(existing.includes('data-picker="Dealer">Another|Old Dealer ✓<'), "an existing dealer is picked from the plan's dealers");
assert.ok(!existing.includes("Add Dealer") && existing.includes("Delete Draft") && existing.includes("Submit for approval"));
assert.ok(text(existing).includes("Existing Dealer · Monthly Plan · December · Rabi 2026 · Asha") && existing.includes('data-history="true"'));
const fresh = view(detail({ dealers: [] }, { dealerType: "NEW", planType: "SEASONAL", monthName: null }) as D);
assert.ok(text(fresh).includes("Add Dealer") && text(fresh).includes("No dealer added yet") && text(fresh).includes("Add a converted dealer"));
const returned = text(view(detail({ status: "RETURNED" }, { decision: { by: "Admin", remarks: "Halve it" }, issues: [{ code: "month_closed", vars: { month: "December" } }] })));
assert.ok(returned.includes("Returned by Admin: Halve it") && returned.includes("December is closed, so this request cannot be applied") && !returned.includes("Delete Draft"));
const approved = view(detail({ status: "APPROVED", canEdit: false }, { approvedAt: "2026-12-20T00:00:00Z" }));
assert.ok(/Approved [^<]*2026/.test(approved) && approved.includes("tab=approved") && !approved.includes("Remove"), "approved: read-only, with the date, and Back returns to its tab");

const over = detail(); over.dealers[0]!.lines[0]!.inputValue = 60; (over.dealers[0]!.lines[1]!.approved as { pending?: number }).pending = 9;
const warned = text(view(over));
assert.ok(warned.includes("Old Dealer · Alpha: the planned months would total 110, above the season target of 100.") && warned.includes("Old Dealer · Beta: another request waiting for approval also adds 9."), warned);
assert.ok(!view(detail()).includes("data-plan-warning"), "nothing to check, no notice");
const noTarget = (over: Record<string, unknown> = {}, additional: Record<string, unknown> = {}) => { const d = detail(over, additional); for (const i of [0, 1]) d.dealers[0]!.lines[i]!.approved.month = { ...month, seasonTarget: 0 }; return view(d); };
assert.ok(text(noTarget()).includes("Old Dealer: no season target for Alpha, Beta. This request adds them to December only."), text(noTarget()));
const together = noTarget({}, { planType: "BOTH" });
assert.ok(!together.includes("no season target") && text(together).includes("Monthly Plan + Season Target · December") && text(together).includes("go to December and to the season target"));
assert.ok(!noTarget({ status: "APPROVED", canEdit: false }, { approvedAt: "2026-12-20T00:00:00Z" }).includes("no season target"), "an approved request is history, not a question");
assert.ok(!noTarget({}, { issues: [{ code: "season_closed", vars: {} }] }).includes("no season target"), "unknown is not the same as none");
const closed = text(view(detail({ seasonOpen: false, canEdit: false, status: "PENDING_ADMIN" }, { issues: [{ code: "season_closed", vars: {} }] })));
assert.ok(closed.includes("Season closed") && closed.includes("can no longer be changed or approved"));

/* ---- 5. wording is editable in Labels ---- */
Object.assign(overrides, { "sales_planning.additional.action.add_dealer": "Bring In Dealer", "sales_planning.additional.type.new": "Fresh Dealer" });
const renamed = text(view(detail({ dealers: [] }, { dealerType: "NEW" }) as D));
assert.ok(renamed.includes("Bring In Dealer") && renamed.includes("Fresh Dealer"));
for (const k of Object.keys(DEFAULT_LABELS).filter(k => k.startsWith("sales_planning.additional."))) assert.equal(labelMeta(k as LabelKey).module, "Additional Plan", k);
console.log("Additional Plan screens: PASS");
