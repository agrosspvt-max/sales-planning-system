/** Seasonal Plan detail: the "Add Market" popup (no inline form; bottom / empty-state button) saves a row INTO THIS plan via POST /api/seasonal-plans { sheetId, … }. */
import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { readFileSync } from "node:fs";
import { Role } from "@prisma/client";
import { DEFAULT_LABELS, type LabelKey } from "@/features/labels/labels";
import { testLoader } from "@/features/dealer-tags/test-loader";

let hooks: unknown[] = [];
let cursor = 0;
const posts: { url: string; body: unknown }[] = [];
let invalidations = 0;
let plans: unknown[] = [];
let selects: { value?: string; options: { value: string; label: string }[]; onChange?: (e: unknown) => void }[] = [];
let sheet: Record<string, unknown> = { id: "sh1", seasonName: "Kharif 2026", seasonOpen: true, ownerName: "Officer One", status: "Draft", own: true };
const season = { id: "s1", name: "Kharif", year: 2026, period: "Apr 2026 → Nov 2026", months: [{ name: "April" }] };
let eligible: { data?: { markets: { id: string | null; territoryMappingId: string | null; name: string }[] }; isLoading?: boolean; error?: Error } = {};
const eligibleQueries: { queryKey: unknown[]; staleTime?: number; gcTime?: number; refetchOnMount?: unknown }[] = [];
const MARKETS = [{ id: "m-pip", territoryMappingId: null, name: "Pipariya" }, { id: "m-bar", territoryMappingId: null, name: "Bareli" }];
let buttons: { children?: React.ReactNode; onClick?: () => void; "aria-label"?: string }[] = [];
let inputs: { placeholder?: string; value?: string; onChange?: (e: { target: { value: string } }) => void; list?: string }[] = [];

const overrides = {
  react: {
    ...React,
    useState: (initial: unknown) => {
      const i = cursor++;
      if (!(i in hooks)) hooks[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [hooks[i], (u: unknown) => { hooks[i] = typeof u === "function" ? (u as (v: unknown) => unknown)(hooks[i]) : u; }];
    },
  },
  "@/features/labels/label-ui": { L: ({ k }: { k: LabelKey }) => <>{DEFAULT_LABELS[k]}</>, useLabel: (k: LabelKey) => DEFAULT_LABELS[k], useLabelResolver: () => (k: LabelKey) => DEFAULT_LABELS[k],
    LabelSectionHeaderRow: ({ leading = 0, sections }: { leading?: number; sections: { labelKey: LabelKey; span: number; tone: string; color?: string }[] }) => <tr data-section-row>{leading > 0 && <th colSpan={leading} />}{sections.map((x, i) => <th key={i} colSpan={x.span} data-tone={x.tone} data-color={x.color}>{DEFAULT_LABELS[x.labelKey]}</th>)}</tr> },
  "@/features/party-planning/party-planning-page": { PartyPlanModeLinks: () => null },
  "./party-planning-page": { PartyPlanModeLinks: () => null },
  "@/components/layout/page-header": { PageHeader: ({ title, subtitle }: { title: string; subtitle?: string }) => <h1>{title}<p>{subtitle}</p></h1> },
  "@tanstack/react-query": {
    useQuery: (o: { queryKey: string[]; staleTime?: number; gcTime?: number; refetchOnMount?: unknown }) => {
      const { queryKey } = o;
      if (queryKey[0] === "seasonal-eligible-markets") { eligibleQueries.push(o); return { isLoading: false, ...eligible }; }
      if (queryKey[0] === "territory-markets") throw new Error("Seasonal Planning must not read the global Market list");
      return { data: { sheet, season, plans }, isLoading: false }; // ["seasonal-sheet", id, search]
    },
    useQueryClient: () => ({ invalidateQueries: () => { invalidations += 1; } }),
    useMutation: (o: { mutationFn: (v?: unknown) => Promise<unknown>; onSuccess?: () => void; onError?: (e: unknown) => void }) => ({
      isPending: false,
      mutate: (v?: unknown) => { void o.mutationFn(v).then(() => o.onSuccess?.(), (e) => o.onError?.(e)); },
    }),
  },
  "@/lib/api-client": { api: { get: async () => [], put: async () => ({}), del: async () => ({}), post: async (url: string, body: unknown) => { posts.push({ url, body }); return {}; } } },
  "@/components/ui/button": { Button: (p: { children?: React.ReactNode; onClick?: () => void }) => { buttons.push(p); return <button>{p.children}</button>; } },
  "@/components/ui/input": { Input: (p: { placeholder?: string; value?: string; list?: string }) => { inputs.push(p as (typeof inputs)[number]); return <input placeholder={p.placeholder} defaultValue={p.value} list={p.list} />; } },
  "@/components/ui/select": { NativeSelect: (p: { value?: string; options: { value: string; label: string }[]; onChange?: (e: unknown) => void }) => { selects.push(p as (typeof selects)[number]); return <select defaultValue={p.value}>{p.options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}</select>; } },
  "@/components/ui/dialog": {
    Dialog: ({ children }: { children: React.ReactNode }) => <div data-dialog>{children}</div>,
    DialogContent: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogHeader: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    DialogTitle: ({ children }: { children: React.ReactNode }) => <h2>{children}</h2>,
    DialogFooter: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
  },
};
const { SeasonalPlanDetailPage } = testLoader(overrides)("src/features/party-planning/seasonal-planning-page.tsx") as { SeasonalPlanDetailPage: React.ComponentType<{ role: Role; sheetId: string; stage?: string }> };

const render = (role: Role = Role.SALES_OFFICER, stage: string = "create") => {
  cursor = 0; buttons = []; inputs = []; selects = [];
  const html = renderToStaticMarkup(<SeasonalPlanDetailPage role={role} sheetId="sh1" stage={stage} />);
  hooks.length = cursor; // a component that is no longer rendered (the closed popup) loses its state, like a real unmount
  return html;
};
/** The grouped heading row must cover exactly the rendered columns (the automatic S.No column included) so bands, tints and headings line up. */
const assertGroupedHeader = (html: string, groups: string[]) => {
  const rows = [...html.matchAll(/<tr[^>]*>(.*?)<\/tr>/g)].map((m) => m[1]!);
  const grouped = rows.find((r) => r.includes("data-section-row") || groups.every((g) => r.includes(g)))!;
  const heads = [...rows[0]!.matchAll(/<th([^>]*)>/g)].map((m) => Number(/colSpan="(\d+)"/.exec(m[1]!)?.[1] ?? 1)).reduce((a, b) => a + b, 0);
  const columns = [...rows[1]!.matchAll(/<th[ >]/g)].length;
  assert.equal(heads, columns, "group headings span exactly the rendered columns");
  assert.ok(groups.every((g) => grouped.includes(g)), `groups: ${groups.join(", ")}`);
  assert.ok(html.includes("<colgroup>"), "colgroup present");
  assert.ok(html.includes('data-color="#FF3445"'), "the main planning-input group uses Recovery's red heading");
};
const click = (label: string) => { const b = buttons.filter((x) => String(x.children).includes(label)); assert.ok(b.length >= 1, `button "${label}"`); b[b.length - 1]!.onClick!(); };
const count = (html: string, text: string) => html.split(text).length - 1;
const type = (placeholder: string, value: string) => inputs.filter((i) => i.placeholder === placeholder).at(-1)!.onChange!({ target: { value } });
const tick = () => new Promise((r) => setTimeout(r, 0));
const PLAN = { id: "p1", sheetId: "sh1", canReview: false, seasonName: "Kharif", ownerName: "Officer One", marketId: "m-pip", marketName: "Pipariya", type: "Existing", marketPotential: "B", status: "—", appointmentDate: null, approvalStatus: "DRAFT", rejectionStage: null, rejectionReason: null, rmDecidedByName: null, rmDecidedAt: null, adminDecidedByName: null, adminDecidedAt: null, createdAt: "2026-10-07T00:00:00.000Z", editable: true };

async function main() {
  eligible = { data: { markets: MARKETS } };
  // 1) Empty list: no inline form, the empty state carries ONE "+ Add Market" button.
  let html = render();
  assert.ok(html.includes("No Seasonal Plans here yet."));
  assert.ok(!html.includes("Tentative party name") && !html.includes("Search Market…") && !/Add plan/.test(html), "the permanent inline Market / Party Name / Add plan form is gone");
  assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 1, "exactly one Add Market button in the empty state");
  // Same layout as the populated state: the message stays in the table; the button is in the separate bottom row, outside the table.
  const emptyCell = /<td[^>]*>No Seasonal Plans here yet\.<\/td>/.exec(html);
  assert.ok(emptyCell && !emptyCell[0].includes("Add Market"), "the empty-state cell holds only the message");
  assert.ok(html.lastIndexOf("Add Market") > html.lastIndexOf("</table>"), "the Add Market button is below the table, in the footer row");
  assert.match(html, /border-t p-2"><div><button>[^]*Add Market<\/button><\/div>/, "the SAME footer row (border-t p-2) as the populated state");
  assert.ok(!html.includes("data-dialog"), "no popup until the button is clicked");

  // 2) Click → the popup opens with Market*, Party Name*, Cancel, Add Plan.
  click("Add Market");
  html = render();
  for (const text of ["Market *", "Cancel", "Add Plan", "Search Market…"]) assert.ok(html.includes(text), text);
  assert.ok(!html.includes("Party Name") && !html.includes("Tentative party name") && inputs.filter((i) => i.placeholder !== "Search Market…" && i.placeholder !== "Search Market...").length === 0, "the popup asks for the Market only — no Party Name field");
  assert.ok(inputs.some((i) => i.list === "seasonal-add-markets"), "the same searchable Market selector (datalist of eligible Markets)");
  assert.ok(html.includes('<option value="Pipariya"') && html.includes('<option value="Bareli"'), "options are the eligible Markets only");

  // 3) Cancel closes without calling the API.
  click("Cancel");
  html = render();
  assert.ok(!html.includes("data-dialog") && posts.length === 0, "Cancel closes the popup without any change");

  // 4) Validation still works (nothing is sent).
  click("Add Market"); render();
  click("Add Plan"); html = render();
  assert.ok(html.includes("Select a Market from the list.") && posts.length === 0, "a Market is required");
  type("Search Market…", "Not A Market"); render();
  click("Add Plan"); html = render();
  assert.ok(html.includes("Select a Market from the list.") && posts.length === 0, "arbitrary text is not a Market");
  type("Search Market…", "pipariya"); render();

  // 5) Add: the SAME endpoint + payload as before; popup closes, list refreshes, state is cleared, button stays available.
  click("Add Plan"); await tick(); // a chosen Market is all that is needed
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ url: "/api/seasonal-plans", body: { sheetId: "sh1", marketId: "m-pip" } }], "POST /api/seasonal-plans { sheetId, marketId } — no party name; the row joins THIS plan");
  assert.ok(invalidations >= 1, "the plan is refreshed");
  plans = [PLAN];
  html = render();
  assert.ok(!html.includes("data-dialog"), "the popup closed");
  assert.ok(html.includes("Pipariya"), "the new row is in the table");
  assert.ok(!html.includes(">Party Name</th>") && !html.includes("Party Name"), "no Party Name column");
  assert.ok(!html.includes("Season: Kharif") && !html.includes("Apr 2026 → Nov 2026"), "the redundant season banner is gone");
  assert.ok(!html.includes("Search market or party"), "the global search is gone");
  assert.ok(!inputs.some((i) => i.placeholder === "Search Market...") && selects.length === 0 && !html.includes("Search Market..."), "no Market search box and no Market Potential dropdown in the header");
  assert.deepEqual([...html.replace(/<tr data-section-row.*?<\/tr>/, "").matchAll(/<th[^>]*>([^<]*)<\/th>/g)].map((m) => m[1]), ["S.No", "Market", "Type", "Market Potential", "Status", "Date", "Approval", "Action"], "plain headers: compact serial column first; the Market Potential column itself stays (the group row sits above them)");
  for (const gone of ["My plans", "To review", "All plans"]) assert.ok(!html.includes(gone), `the old "${gone}" tab is gone`);
  assert.ok(!html.includes("No Seasonal Plans here yet."));
  assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 1, "ONE Add Market button remains, at the bottom of the list");
  assert.ok(html.lastIndexOf("Add Market") > html.lastIndexOf("</table>"), "…below the table");
  assert.match(html, /border-t p-2"><div><button>[^]*Add Market<\/button><\/div>/, "the same footer row as the empty state");
  // Several rows: all shown, nothing filtered, values unchanged
  plans = [PLAN, { ...PLAN, id: "p2", marketName: "Bareli", marketPotential: "A" }]; html = render();
  assert.ok(html.includes("Pipariya") && html.includes("Bareli") && html.includes(">B<") && html.includes(">A<"), "market names and potentials are displayed as before");
  for (const stage of ["submitted", "approved", "older"]) { html = render(Role.SALES_OFFICER, stage); assert.ok(!html.includes("Search Market...") && selects.length === 0 && html.includes("Bareli"), `${stage}: same plain table`); }
  plans = [PLAN]; html = render();
  click("Add Market"); html = render();
  assert.ok(html.includes("data-dialog"), "it reopens");
  assert.equal(inputs.filter((i) => i.placeholder === "Search Market…").at(-1)!.value, "");

  // 6) Server errors surface inside the popup (here a rejected request).
  hooks = []; plans = [];
  (overrides["@/lib/api-client"].api as { post: unknown }).post = async () => { throw new Error("That Market is not eligible"); };
  render(); click("Add Market"); render(); type("Search Market…", "Bareli"); render(); click("Add Plan"); await tick();
  assert.ok(render().includes("That Market is not eligible"), "backend validation errors are shown, popup stays open");

  // 7) Who sees the button: SO / RM with an open season only (Admin never creates plans; no season → none).
  hooks = []; plans = [];
  for (const role of [Role.SALES_OFFICER, Role.REGIONAL_MANAGER]) { render(role); assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 1, String(role)); }
  render(Role.SUPER_ADMIN); assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 0, "Admin has no Add Market button");
  { // Opened plan = compact Back + breadcrumbs; the notes that used to ride in the subtitle (closed season, another officer's plan) are kept.
    const bar = (stage: string, h = render(Role.SALES_OFFICER, stage)) => h;
    for (const stage of ["create", "submitted", "approved", "older"]) {
      const h = bar(stage);
      assert.ok(!h.includes("<h1") && !h.includes("data-mode") && h.includes('data-testid="plan-detail-bar"') && h.includes(`href="/planning/party/seasonal?stage=${stage}"`), `${stage}: no title / switches, Back keeps the stage`);
      assert.ok(h.includes("Kharif 2026"), `${stage}: the season stays in the breadcrumbs`);
    }
    sheet = { ...sheet, seasonOpen: false };
    assert.ok(bar("older").includes("no longer open") || bar("older").includes(DEFAULT_LABELS["party_planning.common.season_closed"]), "the closed-season note survives without the subtitle");
    sheet = { ...sheet, seasonOpen: true, own: false, ownerName: "Officer Two" };
    assert.ok(bar("submitted", render(Role.REGIONAL_MANAGER, "submitted")).includes("Officer Two"), "another officer's plan is still labelled");
    sheet = { ...sheet, own: true, ownerName: "Officer One" };
  }
  sheet = { ...sheet, seasonOpen: false }; render(); assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 0, "a closed season's plan is read-only: no button");
  sheet = { ...sheet, seasonOpen: true, own: false, ownerName: "Officer Two" }; html = render(Role.REGIONAL_MANAGER);
  assert.equal(buttons.filter((b) => String(b.children).includes("Add Market")).length, 0, "someone else's plan: no Add Market");
  assert.ok(html.includes("Officer Two"), "…and the owner is shown");
  // Review actions live on the rows the caller can act on (they replaced the "To review" tab).
  plans = [{ ...PLAN, editable: false, canReview: true, approvalStatus: "PENDING_RM" }, { ...PLAN, id: "p2", marketName: "Bareli", editable: false, canReview: false, approvalStatus: "PENDING_ADMIN" }];
  render(Role.REGIONAL_MANAGER);
  assert.equal(buttons.filter((b) => String(b.children).includes("Approve")).length, 1, "Approve / Reject only on the row the caller can review");
  assert.equal(buttons.filter((b) => String(b.children).includes("Reject")).length, 1);
  assert.equal(buttons.filter((b) => String(b.children).includes("Submit")).length, 0, "…and no owner actions on someone else's plan");

  // 7b) Eligibility states: scoped query per plan, fresh on every open; loading / error / empty never fall back to a global list.
  sheet = { ...sheet, own: true, ownerName: "Officer One" }; plans = []; hooks = [];
  eligibleQueries.length = 0; render(); click("Add Market"); render();
  const q = eligibleQueries.at(-1)!;
  assert.equal(JSON.stringify(q.queryKey), JSON.stringify(["seasonal-eligible-markets", "sh1"]), "its own cache key, per Seasonal Plan");
  assert.equal(JSON.stringify([q.staleTime, q.gcTime, q.refetchOnMount]), JSON.stringify([0, 0, "always"]), "refetched every time the dialog opens (recent mappings / approvals appear)");
  eligible = { isLoading: true }; hooks = []; render(); click("Add Market"); html = render();
  assert.ok(html.includes("Loading the markets in your territory…") && !html.includes("<datalist"), "loading state, no list");
  assert.equal(buttons.filter((b) => String(b.children).includes("Add Plan")).length, 1);
  eligible = { error: new Error("Seasonal Plan not found") }; hooks = []; render(); click("Add Market"); html = render();
  assert.ok(html.includes("Could not load your markets. Seasonal Plan not found") && !html.includes("<datalist") && !html.includes('<option value="Pipariya"'), "error state — and the global list is never shown instead");
  eligible = { data: { markets: [] } }; hooks = []; render(); click("Add Market"); html = render();
  assert.ok(html.includes("No markets are available for your territory yet.") && !html.includes("<datalist"), "empty eligibility: a clear message, nothing to pick");
  // Karuamor: an edited territory name with no Market record is selectable (id null + the owner's mapping), next to a normal Market and an approved Vacant one
  eligible = { data: { markets: [{ id: "m-bor", territoryMappingId: null, name: "Boring Road" }, { id: null, territoryMappingId: "mp7", name: "Karuamor" }] } }; hooks = []; render(); click("Add Market"); html = render();
  assert.ok(html.includes('<option value="Karuamor"') && html.includes('<option value="Boring Road"') && !html.includes('<option value="Pipariya"') && !html.includes("not selectable"), "both are offered; no 'not selectable' warning exists any more");
  (overrides["@/lib/api-client"].api as { post: unknown }).post = async (url: string, body: unknown) => { posts.push({ url, body }); return {}; }; // (an earlier step swapped in a failing post)
  type("Search Market…", "karuamor"); render(); posts.length = 0;
  click("Add Plan"); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ url: "/api/seasonal-plans", body: { sheetId: "sh1", territoryMappingId: "mp7", expectedMarket: "Karuamor" } }], "a territory name is saved by its mapping reference + the name shown — never a fake Market id, never typed text");
  hooks = []; render(); click("Add Market"); render(); type("Search Market…", "Boring Road"); render(); posts.length = 0; click("Add Plan"); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ url: "/api/seasonal-plans", body: { sheetId: "sh1", marketId: "m-bor" } }], "an ordinary Market still posts its id");
  // Edit uses the SAME scoped list for the plan's own sheet
  eligible = { data: { markets: MARKETS } }; hooks = []; plans = [PLAN]; eligibleQueries.length = 0; render(); buttons.find((b) => b["aria-label"] === "Edit")!.onClick!(); html = render();
  assert.equal(JSON.stringify(eligibleQueries.at(-1)!.queryKey), JSON.stringify(["seasonal-eligible-markets", "sh1"]), "Edit dialog: scoped by the plan's sheet");
  assert.ok(inputs.some((i) => i.list === "seasonal-edit-markets"));
  hooks = []; plans = [];

  // 8) Source-level guards: it is NOT the Territory Mapping request, and nothing server-side changed.
  const src = readFileSync("src/features/party-planning/seasonal-planning-page.tsx", "utf8");
  assert.ok(!src.includes("market-requests") && !src.includes("territory-mapping/market-requests"), "no Market Request / approval workflow is invoked from Seasonal Planning");
  assert.equal(count(src, 'api.post("/api/seasonal-plans", { sheetId, ...choiceBody(choice!) })'), 1, "one create call, in the popup");
  assert.ok(!src.includes("/api/territory-mapping/markets") && !src.includes("territory-markets") && src.includes("/api/seasonal-sheets/${sheetId}/markets"), "choices come from the scoped endpoint, never the global Market list");
  // Create is the persistent workspace: Add Market + Submit all only there; other sections are read-only views of the same plan.
  sheet = { ...sheet, seasonOpen: true, own: true }; plans = [PLAN, { ...PLAN, id: "p2", editable: false }];
  render(Role.SALES_OFFICER, "create");
  assert.deepEqual([buttons.filter((b) => String(b.children).includes("Add Market")).length, buttons.filter((b) => String(b.children).includes("Submit all")).length], [1, 1], "Create: Add Market + Submit all");
  (overrides["@/lib/api-client"].api as { post: unknown }).post = async (url: string, body: unknown) => { posts.push({ url, body }); return {}; }; // (an earlier step swapped in a failing post)
  posts.length = 0; click("Submit all"); await tick();
  assert.deepEqual(JSON.parse(JSON.stringify(posts)), [{ url: "/api/seasonal-sheets/sh1/submit", body: {} }], "one batch submit for the plan");
  for (const st of ["submitted", "approved", "older"]) { html = render(Role.SALES_OFFICER, st); assert.deepEqual([buttons.filter((b) => String(b.children).includes("Add Market")).length, buttons.filter((b) => String(b.children).includes("Submit all")).length], [0, 0], `${st}: no workspace controls`); assert.ok(!html.includes("No Seasonal Plans here yet.")); }
  plans = []; assert.ok(render(Role.SALES_OFFICER, "approved").includes("No approved entries in this plan."));
  // Recovery-style grouped header on every stage/role; the group row spans exactly the rendered columns (S.No included), in empty and populated states.
  for (const [role, stage] of [[Role.SALES_OFFICER, "create"], [Role.SALES_OFFICER, "submitted"], [Role.REGIONAL_MANAGER, "approved"], [Role.SUPER_ADMIN, "older"]] as const) {
    hooks.length = 0; assertGroupedHeader(render(role, stage), ["Market Details", "Progress", "Approval"]);
  }
  console.log("seasonal-add-ui.test.tsx — all assertions passed");
}
main().catch((e) => { console.error(e); process.exit(1); });
