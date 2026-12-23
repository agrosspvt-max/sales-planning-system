"use client";

import { useViewState } from "@/features/navigation/history";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { DealerTableBody as TableBody } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { SchemeBillFields, initialBillEditor, initialProductBillEditor, billEditorPayload } from "./scheme-bill-fields";
import { SchemeDateInput, FormattedNumberInput } from "./scheme-form-inputs";
import { bookingCoverage } from "@/lib/scheme-booking-coverage";
import { Fragment, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { CornerUpLeft, Send, Eye, Info, ShieldCheck, ChevronRight, ChevronLeft, ChevronDown } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatSchemeDate as formatDateShort, formatSchemeCurrency as formatCurrency } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PillNav, UnderlineTabs } from "@/features/planning/plan-list-ui";
import { L, useLabel } from "@/features/labels/label-ui";
import { PlanStateBadge, SchemeStatusBadge, SchemePlanDialog, PLAN_STATUS_LABEL, MarkedValue, conversionDateCell, bookingCell, documentCell, BillingDateValue, PlannedConversionCell, type SchemePlan } from "./scheme-detail-dialog";
import { schemeTable, verifyTint } from "./scheme-table-theme";
import { SchemeSummaryHeads, SchemeSummaryValueCells, SchemeOfficerCell, ColumnFilterHead, metricColCount, ZERO_METRICS, EMPTY_SUMMARY_FILTERS, summaryFilterQuery, type SchemeWiseSummaryPayload, type SummaryFilters } from "./scheme-summary-cells";
import { SchemeOfficerWorkspace, SchemePlanningView } from "./scheme-officer-workspace";
import { SchemeCreatePlanWorkspace } from "./scheme-create-plan";
import { SchemeOfficerViewPlan, DealerWiseComingSoon, SchemeWiseCollapsibleView, SchemeLifecycleTabs, planLifecycle, type Lifecycle } from "./scheme-view-plan";
import { SchemeManagerModeLinks } from "./scheme-follow-up-view";
import { SchemeMasterPage } from "./scheme-master-page";
import { EnrolledSchemesView } from "./scheme-enrolled-view";

const uniq = (xs: (string | null)[]) => [...new Set(xs.filter(Boolean) as string[])];

/** Compact "3 Approved · 1 Pending for RM · 1 Returned" from a group's dealer plans (by planStatus). */
function planSummary(plans: SchemePlan[]): string {
  const counts = new Map<string, number>();
  for (const p of plans) counts.set(p.planStatus, (counts.get(p.planStatus) ?? 0) + (p.numberOfSchemes || 1));
  return [...counts.entries()].map(([s, n]) => `${n} ${PLAN_STATUS_LABEL[s] ?? s}`).join(" · ");
}
/** Compact scheme-status summary "2 Converted · 1 Pending" (by schemeStatus). */
function schemeSummary(plans: SchemePlan[]): string {
  const units = (rows: SchemePlan[]) => rows.reduce((sum, p) => sum + (p.numberOfSchemes || 1), 0);
  const converted = units(plans.filter((p) => p.schemeStatus === "CONVERTED"));
  const declined = units(plans.filter((p) => p.schemeStatus === "DECLINED"));
  const pending = units(plans) - converted - declined;
  const parts: string[] = [];
  if (converted) parts.push(`${converted} Converted`);
  if (declined) parts.push(`${declined} Declined`);
  if (pending) parts.push(`${pending} Pending`);
  return parts.join(" · ") || "—";
}

/**
 * Scheme Planning entry (/planning/scheme — CREATE PLAN) — role-aware. Sales Officers get the field-sales
 * create flow (Running Schemes → planning page); Super Admin gets Scheme Master, since for an Admin
 * "creating a plan" means authoring the scheme itself; Regional Managers keep their existing review
 * workspace (approve/reject/return their team's plans, plus their own Running Schemes create tab).
 */
export function SchemePlanningPage({ role, userId }: { role: Role; userId: string }) {
  if (role === Role.SALES_OFFICER) return <SchemeOfficerWorkspace />;
  if (isAdministrativeRole(role)) return <SchemeAdminCreatePlan role={role} />;
  return <SchemeManagerCreatePlan role={role} userId={userId} />;
}

/** Team-officers dropdown source (RM's own Sales Officers). Reused by the RM Create Plan / View Plans shells. */
function useTeamOfficers() {
  return useQuery<{ id: string; name: string }[]>({ queryKey: ["scheme-team-officers"], queryFn: () => api.get("/api/schemes/team-officers") });
}

/** The scope pill row shared by the RM Create Plan and View Plans shells. */
function RmScopeBar<T extends string>({ value, onChange, items, officers, officerId, onOfficer, showOfficer }: {
  value: T; onChange: (v: T) => void; items: { value: T; label: string }[];
  officers: { id: string; name: string }[]; officerId: string; onOfficer: (id: string) => void; showOfficer: boolean;
}) {
  return (
    <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
      <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.section.scope" /></div>
      <div className="flex flex-wrap items-center gap-3">
        <PillNav value={value} onChange={onChange} items={items} />
        {showOfficer && (
          <NativeSelect className="w-56" placeholder="Select a Sales Officer…" value={officerId} onChange={(e) => onOfficer(e.target.value)} options={officers.map((o) => ({ value: o.id, label: o.name }))} />
        )}
      </div>
      {showOfficer && officers.length === 0 && <p className="text-xs text-muted-foreground"><L k="scheme_planning.state.no_team_officers" /></p>}
    </div>
  );
}

/**
 * Regional Manager → CREATE PLAN. The Sales-Officer create workflow, plus RM scope:
 *   My Schemes    — the RM plans their own dealers (controlled `SchemeCreatePlanWorkspace`, self).
 *   Team Schemes  — pick a team Sales Officer; the RM plans ON THEIR BEHALF (plan.salesOfficerId = that SO,
 *                   enforced server-side by `resolveTargetOfficer`).
 *   All Plan View — every team member as a section, each with the same collapsible create table.
 * Review stays on View Plans (a separate flip), so this route is purely the planning surface.
 */
function SchemeManagerCreatePlan({ role, userId }: { role: Role; userId: string }) {
  const [scope, setScope] = useViewState<"self" | "team" | "all">("scheme-planning-page.createScope", "self", "step");
  const [officerId, setOfficerId] = useViewState("scheme-planning-page.createOfficerId", "");
  const { data: officers = [] } = useTeamOfficers();
  const lMy = useLabel("scheme_planning.view.my_schemes");
  const lTeam = useLabel("scheme_planning.view.team_schemes");
  const lAllView = useLabel("scheme_planning.view.all_plan_view");
  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Scheme Planning" }, { label: "Create Plan" }]}
        title="Scheme Planning"
        subtitle="Plan your own dealers, or plan on behalf of a Sales Officer on your team."
      />
      <SchemeManagerModeLinks active="planning" role={role} />
      <RmScopeBar
        value={scope}
        onChange={(v) => { setScope(v); setOfficerId(""); }}
        items={[{ value: "self", label: lMy }, { value: "team", label: lTeam }, { value: "all", label: lAllView }]}
        officers={officers}
        officerId={officerId}
        onOfficer={setOfficerId}
        showOfficer={scope === "team"}
      />
      {scope === "all" ? (
        <SchemeAllPlanView userId={userId} officers={officers} />
      ) : scope === "team" ? (
        officerId
          ? <SchemeCreatePlanWorkspace key={officerId} enableRmScope hideScopeSelector controlledOfficerId={officerId} userId={userId} />
          : <div className="rounded-lg border bg-background py-10 text-center text-muted-foreground">Select a Sales Officer to plan on their behalf.</div>
      ) : (
        <SchemeCreatePlanWorkspace key="self" enableRmScope hideScopeSelector controlledOfficerId={userId} userId={userId} />
      )}
    </div>
  );
}

/** All Plan View — the RM's whole team, one section per Sales Officer (own first), each reusing the exact
 *  collapsible create table so the RM can plan on behalf of any member from a single screen. */
function SchemeAllPlanView({ userId, officers }: { userId: string; officers: { id: string; name: string }[] }) {
  const sections = [{ id: userId, name: "My Schemes (you)" }, ...officers];
  return (
    <div className="space-y-6">
      {sections.map((o) => (
        <div key={o.id} className="space-y-2">
          <div className="text-sm font-semibold">{o.name}</div>
          <SchemeCreatePlanWorkspace key={o.id} enableRmScope hideScopeSelector controlledOfficerId={o.id} userId={userId} />
        </div>
      ))}
    </div>
  );
}

/**
 * Regional Manager → VIEW PLANS. My Schemes / Team Schemes narrow to one officer (server-validated); All
 * Plans is the team-wide, Sales-Officer-attributed view; Review flips to the existing (unchanged) review
 * workspace, embedded so the outer chrome isn't duplicated.
 */
function SchemeManagerViewPlans({ role, userId }: { role: Role; userId: string }) {
  const [scope, setScope] = useViewState<"self" | "team" | "all" | "review">("scheme-planning-page.viewScope", "self", "step");
  const [officerId, setOfficerId] = useViewState("scheme-planning-page.viewOfficerId", "");
  const [planningId, setPlanningId] = useState<string | null>(null); // "Continue Planning" (My Schemes only)
  const { data: officers = [] } = useTeamOfficers();
  // Labels resolved unconditionally (before any early return) so hook order is stable.
  const lMy = useLabel("scheme_planning.view.my_schemes");
  const lTeam = useLabel("scheme_planning.view.team_schemes");
  const lAll = useLabel("scheme_planning.view.all_plans");
  const lReview = useLabel("scheme_planning.view.review");

  if (planningId) return <SchemePlanningView schemeId={planningId} onBack={() => setPlanningId(null)} />;

  const effOfficer = scope === "self" ? userId : scope === "team" ? officerId : undefined;
  return (
    <div className="space-y-5">
      <PageHeader
        crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Scheme Planning" }, { label: "View Plan" }]}
        title="Scheme Planning"
        subtitle="View your plans and your team's, or switch to Review to act on pending plans."
      />
      <SchemeManagerModeLinks active="view" role={role} />
      <RmScopeBar
        value={scope}
        onChange={(v) => { setScope(v); setOfficerId(""); }}
        items={[{ value: "self", label: lMy }, { value: "team", label: lTeam }, { value: "all", label: lAll }, { value: "review", label: lReview }]}
        officers={officers}
        officerId={officerId}
        onOfficer={setOfficerId}
        showOfficer={scope === "team"}
      />

      {scope === "review" ? (
        <SchemeReviewWorkspace role={role} userId={userId} embedded />
      ) : scope === "team" && !officerId ? (
        <div className="rounded-lg border bg-background py-10 text-center text-muted-foreground">Select a Sales Officer to view their plans.</div>
      ) : (
        <SchemeLifecycleTabs
          key={scope + (officerId || "")}
          renderSchemeWise={(lifecycle: Lifecycle) => (
            <SchemeWiseCollapsibleView
              onOpen={setPlanningId}
              officerId={scope === "all" ? undefined : effOfficer}
              groupByOfficer={scope === "all"}
              ownUserId={userId}
              showAction={scope === "self"}
              showOfficerCol={scope !== "all"}
              lifecycle={lifecycle}
            />
          )}
          renderEnrolled={() => <EnrolledSchemesView officerId={effOfficer} schemeStatusFilter="OPEN" />}
        />
      )}
    </div>
  );
}

/**
 * Super Admin → Create Plan. This is the EXISTING Scheme Master, reused — not a copy of it. Every scheme
 * behaviour (create, edit, Open/Closed + State filters, close/reopen, scheme period and last booking date,
 * the installment rule builder, the Enrolled Scheme pill) comes from `SchemeMasterPage`, which remains the
 * single source of truth and stays reachable from its own Master Data route. Only the breadcrumb trail and
 * the mode bar are supplied here, so the page reads as part of Scheme Planning. Authorization is unchanged:
 * every mutating scheme endpoint still enforces Super Admin server-side, and Regional Managers never reach
 * this branch.
 *
 * Below it, the same scheme → dealers collapsible structure the field roles now plan with, in READ-ONLY form
 * (`readOnly`): an Admin can see who has been planned into each running scheme and reach Info / View Document
 * / Share, but gets no Add Dealer and no Save Draft / Submit. Admin authority is untouched — reviewing,
 * verifying and acting on plans stay in View Plan, and nothing here makes Admin an SO-scoped planner.
 */
function SchemeAdminCreatePlan({ role }: { role: Role }) {
  // Two inner options: "View All Scheme" (the Scheme Master list, its internal Enrolled pill hidden here)
  // and "Planned Scheme" (the existing read-only Planned Dealers by Scheme section — moved, not redesigned).
  const [adminView, setAdminView] = useViewState<"schemes" | "planned">("scheme-planning-page.adminView", "schemes", "step");
  const lViewAll = useLabel("scheme_planning.view.view_all_scheme");
  const lPlanned = useLabel("scheme_planning.view.planned_scheme");
  return (
    <div className="space-y-5">
      <SchemeMasterPage
        hideViewToggle
        crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Scheme Planning" }, { label: "Create Plan" }]}
        nav={
          <div className="space-y-3">
            {/* Top-level module bar — unchanged (Create Plan | View Plan | Follow-up Plans). */}
            <SchemeManagerModeLinks active="planning" role={role} />
            {/* Inner secondary tabs for Admin Create Plan — clean underlined tabs (Sales Planning style),
                on their own line below the primary Create Plan | View Plan | Follow-up Plans navigation. */}
            <UnderlineTabs
              value={adminView}
              onChange={setAdminView}
              items={[{ value: "schemes", label: lViewAll }, { value: "planned", label: lPlanned }]}
            />
          </div>
        }
        hideList={adminView !== "schemes"}
      />
      {adminView === "planned" && (
        <div className="space-y-1.5">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Planned Dealers by Scheme</div>
          <SchemeCreatePlanWorkspace readOnly />
        </div>
      )}
    </div>
  );
}

/**
 * Scheme Planning · VIEW PLAN (/planning/scheme/plans) — role-aware in the same way. Sales Officers get their
 * own View Plan workspace (Scheme-wise / Dealer-wise / Enrolled Scheme); Super Admin gets the same three-way
 * structure over organization-wide data, and Regional Managers get the review workspace exactly as before.
 * Both manager roles render `SchemeReviewWorkspace`; only its chrome differs (see there).
 */
export function SchemeViewPlansPage({ role, userId }: { role: Role; userId: string }) {
  if (role === Role.SALES_OFFICER) return <SchemeOfficerViewPlan />;
  if (role === Role.REGIONAL_MANAGER) return <SchemeManagerViewPlans role={role} userId={userId} />;
  return <SchemeReviewWorkspace role={role} userId={userId} />;
}

interface SchemeGroup { schemeId: string; schemeName: string; plans: SchemePlan[] }
type ReasonPrompt = { title: string; confirmLabel: string; require: boolean; run: (remarks: string) => void };

/**
 * Panels this workspace can show. `review` is the grouped scheme → dealers table; `running` is the RM-only
 * create tab; `enrolled` and `dealer` are the shared Enrolled Scheme view and the Dealer-wise placeholder.
 * The Admin View Plan tabs below are a presentation of the same states — no second state machine.
 */
type ReviewView = "review" | "running" | "enrolled" | "dealer";


/**
 * RM/Admin review — the SAME grouped, collapsible SCHEME → DEALERS structure for both roles. Only the
 * available actions differ by role: RM approves/returns/rejects planning (incl. Return Entire Scheme);
 * Super Admin verifies enrollment documents. Row-level DealerSchemePlan statuses are never changed by the
 * grouping itself; every action reuses the existing endpoints.
 *
 * The CHROME around that table is role-shaped, because the two roles reach it from different places:
 *   Regional Manager — rendered at BOTH /planning/scheme and /planning/scheme/plans, fronted by the
 *     [Scheme Planning | Follow-up Plans] bar and the Review · Running Schemes · Enrolled Scheme pills.
 *     Unchanged.
 *   Super Admin — rendered only at /planning/scheme/plans (Create Plan is Scheme Master), presented as
 *     View Plan: [Create Plan | View Plan | Follow-up Plans] and the [Scheme-wise | Dealer-wise |
 *     Enrolled Scheme] tabs, where Scheme-wise is this very table with every Admin action intact.
 * The data is identical either way and stays server-scoped: `listSchemePlans` applies `getOfficerScope`, so
 * an Admin receives organization-wide plans and an RM their group's — nothing is filtered in the browser.
 */
function SchemeReviewWorkspace({ role, userId, embedded = false }: { role: Role; userId: string; embedded?: boolean }) {
  const qc = useQueryClient();
  const isManager = role === Role.REGIONAL_MANAGER;
  const isAdmin = isAdministrativeRole(role);

  // View Plan (Admin Scheme-wise + RM Review) excludes Draft/Returned/Rejected — those live in Create Plan.
  const { data: rows, isLoading } = useQuery<SchemePlan[]>({ queryKey: ["scheme-plans", "view", "all"], queryFn: () => api.get("/api/scheme-plans?bucket=view") });
  // Admin View Plan → Scheme-wise: the rich server-aggregated summary (metrics + scope active-dealer denom).
  // Same scope as the plan list; loaded only for Admin (RM Review keeps its approval columns).
  // Column filters (State / Sales Officer / Booking / Document) recalculate the metrics server-side.
  const [filters, setFilters] = useViewState<SummaryFilters>("scheme-planning-page.filters", EMPTY_SUMMARY_FILTERS);
  const filterQ = summaryFilterQuery(filters);
  // Admin View Plan lifecycle tabs (first level) + Scheme-wise/Dealer-wise (second level). The lifecycle
  // narrows the SAME review table + summary; Submitted keeps the admin approve/return/reject dropdown,
  // Approved keeps Verify. RM's chrome is unchanged (it reaches Review via the RM View Plans scope bar).
  const [adminLifecycle, setAdminLifecycle] = useViewState<Lifecycle | "ENROLLED">("scheme-planning-page.adminLifecycle", "SUBMITTED");
  const [adminRep, setAdminRep] = useViewState<"scheme" | "dealer">("scheme-planning-page.adminRep", "scheme");
  // The summary metrics must match the rows the current lifecycle tab shows (Submitted/Approved/Older).
  const summaryLifecycle: Lifecycle | undefined = isAdmin && adminLifecycle !== "ENROLLED" ? adminLifecycle : undefined;
  const summaryQ = [filterQ, summaryLifecycle ? `lifecycle=${summaryLifecycle}` : ""].filter(Boolean).join("&");
  const { data: summary } = useQuery<SchemeWiseSummaryPayload>({ queryKey: ["scheme-summary", "all", filterQ, summaryLifecycle ?? "all"], queryFn: () => api.get(`/api/scheme-plans/scheme-summary${summaryQ ? `?${summaryQ}` : ""}`), enabled: isAdmin && adminRep === "scheme" && adminLifecycle !== "ENROLLED" });
  const summaryByScheme = useMemo(() => new Map((summary?.rows ?? []).map((r) => [r.schemeId, r])), [summary]);
  const stateOptions = useMemo(() => (summary?.filterOptions.states ?? []).map((s) => ({ value: s, label: s })), [summary]);
  const officerOptions = useMemo(() => (summary?.filterOptions.officers ?? []).map((o) => ({ value: o.id, label: o.name })), [summary]);
  // Filter the grouped rows client-side by the SAME selection (Admin only) so rows/detail match the filtered
  // summary; the metric NUMBERS come from the server aggregation.
  const planMatches = useMemo(() => (p: SchemePlan) =>
    (filters.states.length === 0 || (p.state != null && filters.states.includes(p.state))) &&
    (filters.officers.length === 0 || filters.officers.includes(p.salesOfficerId)) &&
    (filters.booking.length === 0 || (p.adminBookingStatus != null && filters.booking.includes(p.adminBookingStatus))) &&
    (filters.documents.length === 0 || (p.adminDocumentStatus != null && filters.documents.includes(p.adminDocumentStatus))),
  [filters]);
  const [detail, setDetail] = useState<SchemePlan | null>(null);
  const [verify, setVerify] = useState<SchemePlan | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set()); // collapsed by default
  const [reason, setReason] = useState<ReasonPrompt | null>(null);
  // RM gets a "Running Schemes" tab to CREATE plans (skips RM approval); Admin has no create.
  const [view, setView] = useState<ReviewView>("review");
  const [verifyCols, setVerifyCols] = useState(true); // horizontal collapse of the 4 verification columns (UI-only, expanded by default)
  // Admin View-Plan tab labels (global label dictionary): first-level lifecycle + second-level view.
  const adminLifecycleTabs: { value: Lifecycle | "ENROLLED"; label: string }[] = [
    { value: "SUBMITTED", label: useLabel("scheme_planning.view.submitted") },
    { value: "APPROVED", label: useLabel("scheme_planning.view.approved") },
    { value: "ENROLLED", label: useLabel("scheme_planning.view.enrolled_plans") },
    { value: "OLDER", label: useLabel("scheme_planning.view.older_plans") },
  ];
  const adminRepTabs: { value: "scheme" | "dealer"; label: string }[] = [
    { value: "scheme", label: useLabel("scheme_planning.view.scheme_wise") },
    { value: "dealer", label: useLabel("scheme_planning.view.dealer_wise") },
  ];
  const invalidate = () => qc.invalidateQueries({ queryKey: ["scheme-plans"] });

  const groups = useMemo<SchemeGroup[]>(() => {
    const map = new Map<string, SchemeGroup>();
    // Admin filters narrow the population; RM has no filter UI so planMatches passes everything. For Admin the
    // active lifecycle tab (Submitted/Approved/Older) further filters which plans the table shows.
    const lcMatch = (p: SchemePlan) => !isAdmin || adminLifecycle === "ENROLLED" || planLifecycle(p) === adminLifecycle;
    for (const p of (rows ?? []).filter(planMatches).filter(lcMatch)) {
      const g = map.get(p.schemeId) ?? { schemeId: p.schemeId, schemeName: p.schemeName, plans: [] };
      g.plans.push(p);
      map.set(p.schemeId, g);
    }
    return [...map.values()].sort((a, b) => a.schemeName.localeCompare(b.schemeName));
  }, [rows, planMatches, isAdmin, adminLifecycle]);

  // Admin Submitted-tab counts (across the filtered, submitted rows) for the count strip.
  const adminSubmittedCounts = useMemo(() => {
    let rm = 0, admin = 0, total = 0;
    for (const g of groups) for (const p of g.plans) {
      const units = p.numberOfSchemes || 1;
      total += units;
      if (p.planStatus === "PENDING_RM") rm += units;
      else if (p.planStatus === "PENDING_APPROVAL") admin += units;
    }
    return { rm, admin, total };
  }, [groups]);

  const submit = useMutation({ mutationFn: (id: string) => api.post(`/api/scheme-plans/${id}/submit`, {}), onSuccess: invalidate, onError: (e) => alert((e as Error).message) });
  const act = useMutation({
    mutationFn: (v: { id: string; action: "approve" | "reject" | "return"; remarks?: string }) => api.post(`/api/scheme-plans/${v.id}/act`, { action: v.action, remarks: v.remarks }),
    onSuccess: invalidate,
    onError: (e) => alert((e as Error).message),
  });
  const adminAct = useMutation({
    mutationFn: (v: { id: string; action: "approve" | "reject" | "return"; remarks?: string }) => api.post(`/api/scheme-plans/${v.id}/admin-act`, { action: v.action, remarks: v.remarks }),
    onSuccess: invalidate,
    onError: (e) => alert((e as Error).message),
  });
  // Return Entire Scheme — reuse the per-dealer return endpoint for every applicable submitted plan.
  const bulkReturn = useMutation({
    mutationFn: async (v: { ids: string[]; remarks: string }) => {
      for (const id of v.ids) await api.post(`/api/scheme-plans/${id}/act`, { action: "return", remarks: v.remarks });
    },
    onSuccess: invalidate,
    onError: (e) => alert((e as Error).message),
  });

  const toggle = (schemeId: string) => setExpanded((prev) => { const next = new Set(prev); if (next.has(schemeId)) next.delete(schemeId); else next.add(schemeId); return next; });

  // planStatus is the source of truth for every RM/Admin decision (no branching on legacy planningStatus).
  const canSubmit = (r: SchemePlan) => r.salesOfficerId === userId && (r.planStatus === "DRAFT" || r.planStatus === "RETURNED");
  const canRmAct = (r: SchemePlan) => isManager && r.salesOfficerId !== userId && r.planStatus === "PENDING_RM";
  // Admin is final authority: acts on Pending Approval, and may OVERRIDE a plan still Pending for RM.
  const canAdminAct = (r: SchemePlan) => isAdmin && (r.planStatus === "PENDING_APPROVAL" || r.planStatus === "PENDING_RM");
  // Admin verifies an Approved plan (three-column); enrollment follows only when payment + document complete.
  const canVerify = (r: SchemePlan) => isAdmin && r.planStatus === "APPROVED";
  // Dealers an RM may return in bulk for a scheme (plans pending for RM, not the RM's own).
  const rmReturnable = (g: SchemeGroup) => g.plans.filter((p) => isManager && p.salesOfficerId !== userId && p.planStatus === "PENDING_RM");

  // Admin Submitted → the expanded dealer rows use the SAME six-column config as the Sales Officer Submitted
  // view (Dealer · Planned Conversion · Schemes · Total Amount · Planning Date · Plan Status) — no Sales
  // Officer / State / Scheme Status / verification columns. Approved & Older keep the full lifecycle table.
  // Scoped to Admin so RM Review is unaffected. Presentation-only: same data, same query, same grouping.
  const submitted = isAdmin && adminLifecycle === "SUBMITTED";
  const approved = isAdmin && adminLifecycle === "APPROVED";

  // Admin View-Plan Scheme-wise: Scheme, State, Sales Officer(s), + summary metrics. Submitted hides four
  // verification metrics (Converted Dealers, Booking Amount, Document Status, Billing Status), so the metric
  // count — and therefore the colSpan for skeleton/empty/nested rows — shrinks accordingly.
  // RM Review (unchanged): Scheme, Planned Dealers, Converted Dealers, Sales Officer(s), State, Plan Status, Scheme Status, Actions.
  const COLS = isAdmin ? 3 + metricColCount(submitted, approved) : 8;

  // What the body renders. Admin maps its lifecycle/representation tabs onto the existing panels: Dealer-wise →
  // placeholder, Enrolled Plans → the Enrolled view (open schemes only), everything else → the review table
  // (filtered to the active lifecycle). RM keeps its own Review / Running / Enrolled pills.
  const effectiveView: ReviewView = isAdmin ? (adminRep === "dealer" ? "dealer" : adminLifecycle === "ENROLLED" ? "enrolled" : "review") : view;

  return (
    <div className="space-y-5">
      {/* When `embedded` (the RM View Plans "Review" flip), the outer chrome is supplied by the host, so the
          workspace renders only its own pills + table — the review functionality itself is unchanged. */}
      {!embedded && (
      <PageHeader
        crumbs={
          isAdmin
            ? [{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Scheme Planning" }, { label: "View Plan" }]
            : [{ label: "Planning" }, { label: "Scheme Planning" }]
        }
        title="Scheme Planning"
        subtitle={isManager ? "Approve, reject or return your team's scheme plans." : "Every scheme planned across the organization — verify enrollment documents and enroll dealers."}
        actions={undefined}
      />
      )}

      {/*
        Level 1 — Admin: Create Plan | View Plan | Follow-up Plans (View Plan active, since Create Plan is
        Scheme Master). RM: rendered by the host when embedded; otherwise the standalone bar.
      */}
      {!embedded && <SchemeManagerModeLinks active={isAdmin ? "view" : "planning"} role={role} />}

      {/*
        Level 2 — Admin: the three View Plan tabs, matching the Sales Officer's structure (no List /
        Collapsible toggle — that was deliberately removed). RM: the existing Review · Running Schemes ·
        Enrolled Scheme pills, unchanged.
      */}
      {isAdmin ? (
        <>
          {/* First level (PLAN TYPE) — Submitted | Approved | Enrolled Plans | Older Plans (boxed segmented). */}
          <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
            <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.section.plan_type" /></div>
            <div className="flex flex-wrap items-center gap-3">
              <PillNav value={adminLifecycle} onChange={setAdminLifecycle} items={adminLifecycleTabs} />
            </div>
          </div>
          {/* Second level — Scheme-wise | Dealer-wise, as clean underlined tabs (Sales Planning style). */}
          <UnderlineTabs value={adminRep} onChange={setAdminRep} items={adminRepTabs} />
        </>
      ) : (
        <div className="flex gap-2">
          <button type="button" onClick={() => setView("review")} className={cn("rounded-full border px-4 py-1.5 text-sm font-medium", view === "review" ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:bg-muted")}><L k="scheme_planning.view.review" /></button>
          {isManager && <button type="button" onClick={() => setView("running")} className={cn("rounded-full border px-4 py-1.5 text-sm font-medium", view === "running" ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:bg-muted")}><L k="scheme_planning.view.running_schemes" /></button>}
          <button type="button" onClick={() => setView("enrolled")} className={cn("rounded-full border px-4 py-1.5 text-sm font-medium", view === "enrolled" ? "border-primary bg-primary text-primary-foreground" : "border-input bg-background hover:bg-muted")}><L k="scheme_planning.view.enrolled_scheme" /></button>
        </div>
      )}

      {effectiveView === "enrolled" ? <EnrolledSchemesView {...(isAdmin ? { schemeStatusFilter: "OPEN" as const } : {})} /> : effectiveView === "dealer" ? <DealerWiseComingSoon /> : effectiveView === "running" ? (
        /*
          RM create tab — the same collapsible Create Plan workspace the Sales Officer uses, with the RM's
          existing My Dealers / My Team → Sales Officer scope control (`enableRmScope`). The scope itself is
          still resolved server-side by `resolveTargetOfficer`, so an RM can only plan for their own team.
        */
        <SchemeCreatePlanWorkspace enableRmScope userId={userId} />
      ) : (
      <>
      {isAdmin && adminLifecycle === "SUBMITTED" && (
        <div className="mb-4 flex flex-wrap gap-3">
          <div className="rounded-lg border bg-muted/20 px-4 py-2"><div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.view.total_schemes" /></div><div className="text-xl font-semibold tabular-nums">{adminSubmittedCounts.total}</div></div>
          <div className="rounded-lg border bg-muted/20 px-4 py-2"><div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.view.rm_pending" /></div><div className="text-xl font-semibold tabular-nums">{adminSubmittedCounts.rm}</div></div>
          <div className="rounded-lg border bg-muted/20 px-4 py-2"><div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground"><L k="scheme_planning.view.admin_pending" /></div><div className="text-xl font-semibold tabular-nums">{adminSubmittedCounts.admin}</div></div>
        </div>
      )}
      <div className={schemeTable.outer}>
        <Table numbered>
          <TableHeader>
            <TableRow>
              <TableHead className="w-8" />
              <TableHead><L k="scheme_planning.col.scheme" /></TableHead>
              {isAdmin ? (
                <>
                  <ColumnFilterHead labelKey="scheme_planning.col.state" options={stateOptions} value={filters.states} onApply={(v) => setFilters((f) => ({ ...f, states: v }))} />
                  <ColumnFilterHead labelKey="scheme_planning.col.sales_officers" options={officerOptions} value={filters.officers} onApply={(v) => setFilters((f) => ({ ...f, officers: v }))} />
                  <SchemeSummaryHeads
                    submitted={submitted}
                    billingCompletion={approved}
                    booking={{ value: filters.booking, onApply: (v) => setFilters((f) => ({ ...f, booking: v })) }}
                    documents={{ value: filters.documents, onApply: (v) => setFilters((f) => ({ ...f, documents: v })) }}
                  />
                </>
              ) : (
                <>
                  <TableHead className="text-right"><L k="scheme_planning.col.planned_dealers" /></TableHead>
                  <TableHead className="text-right"><L k="scheme_planning.col.converted_dealers" /></TableHead>
                  <TableHead><L k="scheme_planning.col.sales_officers" /></TableHead>
                  <TableHead><L k="scheme_planning.col.state" /></TableHead>
                  <TableHead><L k="scheme_planning.col.plan_status" /></TableHead>
                  <TableHead><L k="scheme_planning.col.scheme_status" /></TableHead>
                </>
              )}
              {/* Admin Scheme-wise has no Actions column; RM Review keeps its "Return Entire Scheme" action. */}
              {!isAdmin && <TableHead className="text-right"><L k="scheme_planning.col.actions" /></TableHead>}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={COLS + 1}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
            ) : groups.length === 0 ? (
              <TableRow><TableCell colSpan={COLS + 1} className="py-10 text-center text-muted-foreground">No scheme plans yet.</TableCell></TableRow>
            ) : (
              groups.map((g) => {
                const open = expanded.has(g.schemeId);
                const officers = uniq(g.plans.map((p) => p.salesOfficerName));
                const states = uniq(g.plans.map((p) => p.state));
                const returnable = rmReturnable(g);
                return (
                  <Fragment key={g.schemeId}>
                    <TableRow className={cn("cursor-pointer", schemeTable.parentRow, open && schemeTable.parentRowOpen)} onClick={() => toggle(g.schemeId)}>
                      <TableCell>{open ? <ChevronDown className="h-4 w-4 text-primary" /> : <ChevronRight className="h-4 w-4" />}</TableCell>
                      <TableCell className="font-semibold">{g.schemeName}</TableCell>
                      {isAdmin ? (
                        <>
                          <TableCell>{states.length ? states.map((s) => <Badge key={s} variant="secondary" className="mr-1">{s}</Badge>) : <span className="text-muted-foreground">—</span>}</TableCell>
                          <TableCell className="max-w-[16rem]"><SchemeOfficerCell names={officers} /></TableCell>
                          {/* Metrics from the shared server aggregation; the Planned Dealers denominator is this
                              scheme's own officers' combined dealer universe (per-row, not the global count). */}
                          <SchemeSummaryValueCells submitted={submitted} m={summaryByScheme.get(g.schemeId) ?? ZERO_METRICS} activeDealers={summaryByScheme.get(g.schemeId)?.activeDealers ?? 0} billingCompletionPlans={approved ? g.plans : undefined} />
                        </>
                      ) : (
                        <>
                          <TableCell className="text-right tabular-nums">{new Set(g.plans.map((p) => p.dealerId)).size}</TableCell>
                          <TableCell className="text-right tabular-nums">{new Set(g.plans.filter((p) => p.schemeStatus === "CONVERTED").map((p) => p.dealerId)).size}</TableCell>
                          <TableCell className="max-w-[16rem]"><SchemeOfficerCell names={officers} /></TableCell>
                          <TableCell>{states.length ? states.map((s) => <Badge key={s} variant="secondary" className="mr-1">{s}</Badge>) : <span className="text-muted-foreground">—</span>}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{planSummary(g.plans)}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{schemeSummary(g.plans)}</TableCell>
                        </>
                      )}
                      {!isAdmin && (
                        <TableCell className="text-right" onClick={(e) => e.stopPropagation()}>
                          {isManager && returnable.length > 0 && (
                            <Button
                              size="sm"
                              variant="outline"
                              disabled={bulkReturn.isPending}
                              onClick={() => setReason({
                                title: `Return entire scheme — ${g.schemeName}`,
                                confirmLabel: `Return ${returnable.length} dealer${returnable.length === 1 ? "" : "s"}`,
                                require: true,
                                run: (remarks) => bulkReturn.mutate({ ids: returnable.map((p) => p.id), remarks }),
                              })}
                            >
                              <CornerUpLeft className="h-4 w-4" /> Return Entire Scheme
                            </Button>
                          )}
                        </TableCell>
                      )}
                    </TableRow>
                    {open && (
                      <TableRow>
                        <TableCell colSpan={COLS + 1} className={schemeTable.nestedCell}>
                          <div className={schemeTable.nestedInset}>
                            <div className={schemeTable.nestedShell}>
                            <Table numbered>
                              <TableHeader>
                                <TableRow>
                                  <TableHead><L k="scheme_planning.nested.dealer" /></TableHead>
                                  {submitted ? (
                                    <>
                                      <TableHead><L k="scheme_planning.nested.planned_conversion" /></TableHead>
                                      <TableHead className="text-right"><L k="scheme_planning.nested.schemes" /></TableHead>
                                      <TableHead className="text-right"><L k="scheme_planning.nested.total_amount" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.planning_date" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.plan_status" /></TableHead>
                                      <TableHead className="border-l text-right"><L k="scheme_planning.nested.actions" /></TableHead>
                                    </>
                                  ) : (
                                    <>
                                      <TableHead><L k="scheme_planning.nested.sales_officer" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.state" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.planned_conversion" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.plan_status" /></TableHead>
                                      <TableHead><L k="scheme_planning.nested.scheme_status" /></TableHead>
                                      <TableHead className="w-8 border-l p-0 text-center">
                                        <button type="button" title={verifyCols ? "Hide verification details" : "Show verification details"} aria-label={verifyCols ? "Hide verification details" : "Show verification details"} onClick={() => setVerifyCols((v) => !v)} className="inline-flex items-center justify-center rounded p-1 text-muted-foreground hover:bg-muted hover:text-foreground">
                                          {verifyCols ? <ChevronLeft className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                                        </button>
                                      </TableHead>
                                      {verifyCols && (
                                        <>
                                          <TableHead className={verifyTint.conversion.head}><L k="scheme_planning.nested.conversion_date" /></TableHead>
                                          <TableHead className={verifyTint.booking.head}><L k="scheme_planning.nested.booking_amount" /></TableHead>
                                          <TableHead className={verifyTint.document.head}><L k="scheme_planning.nested.document_status" /></TableHead>
                                          <TableHead className={verifyTint.billing.head}><L k="scheme_planning.nested.billing_date" /></TableHead>
                                        </>
                                      )}
                                      <TableHead className="border-l text-right"><L k="scheme_planning.nested.actions" /></TableHead>
                                    </>
                                  )}
                                </TableRow>
                              </TableHeader>
                              <TableBody>
                                {g.plans.map((r) => (
                                  <TableRow data-dealer-id={r.dealerId} key={r.id}>
                                    <TableCell className="font-medium">
                                      {isAdmin ? (
                                        <div className="flex items-center gap-1.5">
                                          <span><DealerName id={r.dealerId} name={r.dealerName} /></span>
                                          {/* Standalone Info — plan/scheme details + any Sales Officer note. Green when a note exists. */}
                                          <button type="button" title={r.soNote ? "Info · note added" : "Info"} onClick={() => setDetail(r)}>
                                            <Info className={cn("h-3.5 w-3.5", r.soNote ? "text-success" : "text-muted-foreground")} />
                                          </button>
                                        </div>
                                      ) : <DealerName id={r.dealerId} name={r.dealerName} />}
                                    </TableCell>
                                    {submitted ? (
                                      <>
                                        {/* Same six columns as the Sales Officer Submitted view + an Admin-only Actions column. */}
                                        <TableCell><PlannedConversionCell plan={r} /></TableCell>
                                        <TableCell className="text-right tabular-nums">{r.numberOfSchemes}</TableCell>
                                        <TableCell className="text-right tabular-nums">{formatCurrency(r.totalSchemeAmount)}</TableCell>
                                        <TableCell>{r.planningDate ? formatDateShort(r.planningDate) : <span className="text-muted-foreground">—</span>}</TableCell>
                                        <TableCell><PlanStateBadge status={r.planStatus} /></TableCell>
                                        <TableCell className="border-l text-right">
                                          <div className="flex items-center justify-end gap-1">
                                            {canAdminAct(r) && (
                                              <NativeSelect
                                                className="w-32"
                                                value=""
                                                disabled={adminAct.isPending}
                                                onChange={(e) => {
                                                  const a = e.target.value;
                                                  e.currentTarget.value = "";
                                                  if (a === "approve") adminAct.mutate({ id: r.id, action: "approve" });
                                                  else if (a === "return") setReason({ title: `Return dealer — ${r.dealerName}`, confirmLabel: "Return dealer", require: true, run: (remarks) => adminAct.mutate({ id: r.id, action: "return", remarks }) });
                                                  else if (a === "reject") setReason({ title: `Reject dealer — ${r.dealerName}`, confirmLabel: "Reject dealer", require: true, run: (remarks) => adminAct.mutate({ id: r.id, action: "reject", remarks }) });
                                                }}
                                                options={[{ value: "", label: "Action…" }, { value: "approve", label: "Approved" }, { value: "return", label: "Return" }, { value: "reject", label: "Reject" }]}
                                              />
                                            )}
                                          </div>
                                        </TableCell>
                                      </>
                                    ) : (
                                    <>
                                    <TableCell>{r.salesOfficerName}</TableCell>
                                    <TableCell>{r.state ? <Badge variant="secondary">{r.state}</Badge> : <span className="text-muted-foreground">—</span>}</TableCell>
                                    <TableCell><PlannedConversionCell plan={r} /></TableCell>
                                    <TableCell><PlanStateBadge status={r.planStatus} /></TableCell>
                                    <TableCell>{r.planStatus === "APPROVED" ? <SchemeStatusBadge plan={r} /> : <span className="text-muted-foreground">—</span>}</TableCell>
                                    <TableCell className="border-l" />
                                    {verifyCols && (
                                      <>
                                        <TableCell className={cn("whitespace-nowrap", verifyTint.conversion.cell)}><MarkedValue v={conversionDateCell(r)} /></TableCell>
                                        <TableCell className={cn("whitespace-nowrap", verifyTint.booking.cell)}><MarkedValue v={bookingCell(r)} /></TableCell>
                                        <TableCell className={cn("whitespace-nowrap", verifyTint.document.cell)}><MarkedValue v={documentCell(r)} /></TableCell>
                                        <TableCell className={cn("whitespace-nowrap", verifyTint.billing.cell)}><BillingDateValue plan={r} /></TableCell>
                                      </>
                                    )}
                                    <TableCell className="border-l text-right">
                                      <div className="flex items-center justify-end gap-1">
                                        {canSubmit(r) && <Button size="sm" variant="outline" disabled={submit.isPending} onClick={() => submit.mutate(r.id)}><Send className="h-4 w-4" /> Submit</Button>}
                                        {canRmAct(r) && (
                                          <NativeSelect
                                            className="w-28"
                                            value=""
                                            disabled={act.isPending}
                                            onChange={(e) => {
                                              const a = e.target.value;
                                              e.currentTarget.value = "";
                                              if (a === "approve") act.mutate({ id: r.id, action: "approve" });
                                              else if (a === "return") setReason({ title: `Return dealer — ${r.dealerName}`, confirmLabel: "Return dealer", require: true, run: (remarks) => act.mutate({ id: r.id, action: "return", remarks }) });
                                              else if (a === "reject") setReason({ title: `Reject dealer — ${r.dealerName}`, confirmLabel: "Reject dealer", require: true, run: (remarks) => act.mutate({ id: r.id, action: "reject", remarks }) });
                                            }}
                                            options={[{ value: "", label: "Action…" }, { value: "approve", label: "Accept" }, { value: "return", label: "Return" }, { value: "reject", label: "Reject" }]}
                                          />
                                        )}
                                        {canAdminAct(r) && (
                                          <NativeSelect
                                            className="w-32"
                                            value=""
                                            disabled={adminAct.isPending}
                                            onChange={(e) => {
                                              const a = e.target.value;
                                              e.currentTarget.value = "";
                                              if (a === "approve") adminAct.mutate({ id: r.id, action: "approve" });
                                              else if (a === "return") setReason({ title: `Return dealer — ${r.dealerName}`, confirmLabel: "Return dealer", require: true, run: (remarks) => adminAct.mutate({ id: r.id, action: "return", remarks }) });
                                              else if (a === "reject") setReason({ title: `Reject dealer — ${r.dealerName}`, confirmLabel: "Reject dealer", require: true, run: (remarks) => adminAct.mutate({ id: r.id, action: "reject", remarks }) });
                                            }}
                                            options={[{ value: "", label: "Action…" }, { value: "approve", label: "Approved" }, { value: "return", label: "Return" }, { value: "reject", label: "Reject" }]}
                                          />
                                        )}
                                        {canVerify(r) && <Button size="sm" variant="outline" onClick={() => setVerify(r)}><ShieldCheck className="h-4 w-4" /> Verify</Button>}
                                        {/* Admin uses the standalone ⓘ next to the dealer name; RM Review keeps its Info button here. */}
                                        {!isAdmin && <Button size="sm" variant="ghost" onClick={() => setDetail(r)}><Eye className="h-4 w-4" /> Info</Button>}
                                      </div>
                                    </TableCell>
                                    </>
                                    )}
                                  </TableRow>
                                ))}
                              </TableBody>
                            </Table>
                            </div>
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })
            )}
          </TableBody>
        </Table>
      </div>
      </>
      )}

      {detail && <SchemePlanDialog plan={detail} canVerify={false} onClose={() => setDetail(null)} />}
      {verify && <AdminVerifyDialog plan={verify} onClose={() => setVerify(null)} onSaved={() => { setVerify(null); invalidate(); }} />}
      {reason && <ReasonModal prompt={reason} onClose={() => setReason(null)} />}
    </div>
  );
}

/** Shared return/reject reason modal. Reason is mandatory when `prompt.require` is true. */
function ReasonModal({ prompt, onClose }: { prompt: ReasonPrompt; onClose: () => void }) {
  const [remarks, setRemarks] = useState("");
  const invalid = prompt.require && !remarks.trim();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{prompt.title}</DialogTitle></DialogHeader>
        <div className="space-y-2">
          <Label>Reason {prompt.require ? "*" : "(optional)"}</Label>
          <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} placeholder="Explain what needs to be corrected before resubmitting." rows={4} autoFocus />
          <p className="text-xs text-muted-foreground">The Sales Officer will see this reason and can edit and resubmit.</p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button className={cn(prompt.confirmLabel.toLowerCase().includes("reject") && "bg-destructive text-destructive-foreground hover:bg-destructive/90")} disabled={invalid} onClick={() => { prompt.run(remarks.trim()); onClose(); }}>{prompt.confirmLabel}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* --------------------------- Admin three-column verification --------------------------- */

const toDateInput = (v: string | null) => (v ? new Date(v).toISOString().slice(0, 10) : "");
const SO_BOOKING_LABEL: Record<string, string> = { RECEIVED: "Paid", NOT_RECEIVED: "Not paid", PARTIAL: "Partially paid" };
const SO_DOC_LABEL: Record<string, string> = { SIGNED_BUT_NOT_SENT: "Signed but not sent", SIGNED_AND_SENT: "Soft copy sent", HARD_COPY_SENT: "Hard copy sent", DOC_RECEIVED: "HO received hard copy" };

function AdminMark({ mark }: { mark: "" | "✓" | "!" | "✕" }) {
  if (!mark) return null;
  return <span className={cn("font-semibold", mark === "✓" ? "text-success" : mark === "✕" ? "text-destructive" : "text-warning")}>{mark}</span>;
}

/**
 * Admin verification (Field / Sales Officer / Admin). Admin fields start BLANK — the SO value is shown for
 * reference in the middle column but never copied in. ✓/!/✕ appear only for values the Admin explicitly
 * selects. One "Update" saves the verification; the backend auto-enrolls when all four conditions hold
 * (conversion date + booking Received + document Received + billing date). Billing date is disabled until
 * booking + document are both Received. Previously-saved Admin values re-populate on reopen.
 */
export function AdminVerifyDialog({ plan, onClose, onSaved }: { plan: SchemePlan; onClose: () => void; onSaved: () => void }) {
  const partBills = plan.billing?.billMode ?? false;
  const [billRows, setBillRows] = useState(() => plan.productBilling?.active ? initialProductBillEditor(plan, true) : initialBillEditor(plan, true));
  const count = plan.numberOfSchemes || 1;
  const multi = count > 1;
  const instNums = Array.from({ length: count }, (_, i) => i + 1);
  // Seed ONLY from prior Admin values (persisted verification); blank on first open. Never from SO values.
  const [convDate, setConvDate] = useState(toDateInput(plan.adminConversionDate));
  const [booking, setBooking] = useState(plan.adminBookingStatus ?? "");
  const [bookingAmount, setBookingAmount] = useState(plan.adminBookingAmount != null ? String(plan.adminBookingAmount) : "");
  // Booking coverage — how many of the plan's proceeding schemes this Paid booking covers (1..count). Seeds
  // from a prior verification, else defaults to all schemes. Only used when booking is Paid.
  const [bookingCount, setBookingCount] = useState(plan.adminBookingSchemeCount ?? count);
  const bookingPerScheme = plan.bookingAmountPerScheme ?? 0;
  const coverage = booking === "RECEIVED"
    ? bookingCoverage({ plannedSchemes: count, selectedCount: bookingCount, bookingPerScheme, receivedAmount: Number(bookingAmount) || 0 })
    : null;
  const [doc, setDoc] = useState(plan.adminDocumentStatus ?? "");
  const [sameForAll, setSameForAll] = useState(plan.adminBillingSameForAll ?? true);
  const [billDate, setBillDate] = useState(toDateInput(plan.adminBillingDate ?? plan.instances.find((i) => i.instanceNumber === 1)?.adminBillingDate ?? null));
  const [instDates, setInstDates] = useState<Record<number, string>>(() => {
    const m: Record<number, string> = {};
    for (const i of plan.instances) m[i.instanceNumber] = toDateInput(i.adminBillingDate);
    return m;
  });
  const [remarks, setRemarks] = useState("");
  // Pre-placement (Phase 11): Admin confirmed days, seeded from the current confirmed/requested value.
  const prePlacementMax = plan.prePlacementMaxDays ?? 0;
  const [adminPre, setAdminPre] = useState(() => { const v = plan.adminPrePlacementDays ?? plan.prePlacementDays; return v != null && v > 0 ? String(v) : ""; });
  const [error, setError] = useState<string | null>(null);

  // Billing is allowed once booking is Paid AND a document status is chosen — including the special
  // "Question-Mark Converted" case (Paid + Not Received). PARTIAL / Not-paid booking still block billing.
  const canBill = (bk: string, dc: string) => bk === "RECEIVED" && (dc === "RECEIVED_SOFT" || dc === "RECEIVED_HARD" || dc === "NOT_RECEIVED");
  const billingEnabled = canBill(booking, doc);
  const partialNeedsAmount = booking === "PARTIAL" && !(Number(bookingAmount) > 0);
  const coreComplete = !!convDate && !!booking && !!doc && !partialNeedsAmount;
  const perInstance = multi && !sameForAll;
  const billingComplete = billingEnabled && (partBills ? billRows.bills.every(b => !!b.adminBillDate) : perInstance ? instNums.every((n) => !!instDates[n]) : !!billDate);
  // Enrollment still requires the document to be Received (soft/hard); the question-mark case (Paid + Not
  // Received) can record a billing date but never enrolls — mirrors the server's `enrollmentEligible`.
  const docReceived = doc === "RECEIVED_SOFT" || doc === "RECEIVED_HARD";
  const eligible = coreComplete && billingComplete && booking === "RECEIVED" && docReceived;

  // Markers reflect the Admin's CURRENT selection (blank when nothing chosen yet).
  const bookingMark: "" | "✓" | "!" | "✕" = booking === "" ? "" : booking === "RECEIVED" ? "✓" : booking === "PARTIAL" ? "!" : "✕";
  const docMark: "" | "✓" | "!" | "✕" = doc === "" ? "" : doc === "NOT_RECEIVED" ? "✕" : "✓";
  const convMark: "" | "✓" = convDate ? "✓" : "";

  // When booking/document stop qualifying, clear the (now-disabled) billing dates.
  const clearBilling = () => { setBillDate(""); setInstDates({}); if (partBills) setBillRows(row => ({ ...row, bills: row.bills.map(b => ({ ...b, adminBillDate: plan.billing?.bills.find(x => x.partNumber === b.partNumber)?.verified ? b.adminBillDate : "" })) })); };
  const onBooking = (v: string) => { setBooking(v); if (!canBill(v, doc)) clearBilling(); };
  const onDoc = (v: string) => { setDoc(v); if (!canBill(booking, v)) clearBilling(); };

  const mut = useMutation({
    mutationFn: () => api.post(`/api/scheme-plans/${plan.id}/verify`, {
      adminConversionDate: convDate,
      ...(partBills ? { billing: billEditorPayload(billRows, true) } : {}),
      adminBookingStatus: booking,
      adminBookingAmount: booking === "NOT_RECEIVED" ? null : (bookingAmount ? Number(bookingAmount) : null),
      adminBookingSchemeCount: booking === "RECEIVED" ? bookingCount : null,
      adminDocumentStatus: doc,
      adminBillingSameForAll: !perInstance,
      adminBillingDate: billingEnabled && !perInstance ? (billDate || null) : null,
      adminBillingDates: billingEnabled && perInstance ? instNums.map((n) => ({ instanceNumber: n, date: instDates[n] || null })) : undefined,
      // Pre-placement: only send when the scheme allows it; blank ⇒ null (dealer's requested days apply).
      ...(prePlacementMax > 0 ? { adminPrePlacementDays: adminPre === "" ? null : Number(adminPre) } : {}),
      remarks: remarks.trim() || undefined,
    }),
    onSuccess: onSaved,
    onError: (e) => setError((e as Error).message),
  });

  const soBooking = plan.soBookingStatus ? `${SO_BOOKING_LABEL[plan.soBookingStatus] ?? plan.soBookingStatus}${plan.soBookingAmount != null ? ` · ${formatCurrency(plan.soBookingAmount)}` : ""}` : "—";
  const Cell = ({ children }: { children: React.ReactNode }) => <td className="border-b px-3 py-2 align-top">{children}</td>;

  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-3xl overflow-y-auto">
        <DialogHeader><DialogTitle>Verify — {plan.schemeName} · <DealerName id={plan.dealerId} name={plan.dealerName} /></DialogTitle></DialogHeader>
        <div className="overflow-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs uppercase tracking-wide text-muted-foreground">
                <th className="px-3 py-2">Field</th><th className="px-3 py-2">Sales Officer</th><th className="px-3 py-2">Admin</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <Cell><span className="font-medium">Conversion Date *</span></Cell>
                <Cell>{plan.conversionDate ? formatDateShort(plan.conversionDate) : "—"}</Cell>
                <Cell><div className="flex items-center gap-2"><SchemeDateInput className="w-40" value={convDate} onValueChange={setConvDate} /><AdminMark mark={convMark} /></div></Cell>
              </tr>
              <tr>
                <Cell><span className="font-medium">Booking Amount *</span></Cell>
                <Cell>{soBooking}</Cell>
                <Cell>
                  <div className="flex items-center gap-2">
                    <NativeSelect className="w-40" value={booking} onChange={(e) => onBooking(e.target.value)} options={[{ value: "", label: "Choose Booking Status" }, { value: "RECEIVED", label: "Paid" }, { value: "PARTIAL", label: "Partially paid" }, { value: "NOT_RECEIVED", label: "Not paid" }]} />
                    {booking && booking !== "NOT_RECEIVED" && <FormattedNumberInput disabled={partBills && plan.billing?.locked} className="w-28" placeholder="Amount" value={bookingAmount} onValueChange={setBookingAmount} />}
                    <AdminMark mark={bookingMark} />
                  </div>
                  {/* Paid: choose how many schemes the booking covers → Required, and show the Excess. The count
                      is coverage/reporting only; it does not move schemes forward (SO conversion split does). */}
                  {booking === "RECEIVED" && (
                    <div className="mt-2 space-y-1 text-xs">
                      {count > 1 && (
                        <div className="flex items-center gap-2">
                          <span className="w-28 text-muted-foreground">No. of Schemes</span>
                          <NativeSelect className="w-20" value={String(bookingCount)} onChange={(e) => setBookingCount(Number(e.target.value))} options={Array.from({ length: count }, (_, i) => ({ value: String(i + 1), label: String(i + 1) }))} />
                          <span className="text-muted-foreground">of {count}</span>
                        </div>
                      )}
                      <div className="flex items-center gap-2"><span className="w-28 text-muted-foreground">Required Amount</span><span className="tabular-nums font-medium">{formatCurrency(coverage?.requiredAmount ?? 0)}</span></div>
                      {coverage && coverage.valid && coverage.excessAmount > 0 && (
                        <div className="flex items-center gap-2"><span className="w-28 text-muted-foreground">Excess Amount</span><span className="tabular-nums font-medium text-success">{formatCurrency(coverage.excessAmount)}</span></div>
                      )}
                      {coverage && !coverage.valid && bookingAmount !== "" && <p className="text-destructive">{coverage.error}</p>}
                    </div>
                  )}
                </Cell>
              </tr>
              <tr>
                <Cell><span className="font-medium">Document *</span></Cell>
                <Cell>{plan.soDocumentStatus ? SO_DOC_LABEL[plan.soDocumentStatus] ?? plan.soDocumentStatus : "—"}</Cell>
                <Cell>
                  <div className="flex items-center gap-2">
                    <NativeSelect className="w-52" value={doc} onChange={(e) => onDoc(e.target.value)} options={[{ value: "", label: "Choose Document Status" }, { value: "RECEIVED_SOFT", label: "Received Soft Copy" }, { value: "RECEIVED_HARD", label: "Received Hard Copy" }, { value: "NOT_RECEIVED", label: "Not Received" }]} />
                    <AdminMark mark={docMark} />
                  </div>
                </Cell>
              </tr>
              {partBills ? null : !multi ? (
                <tr>
                  <Cell><span className="font-medium">Billing Date</span></Cell>
                  <Cell>{plan.billingDate ? formatDateShort(plan.billingDate) : "—"}</Cell>
                  <Cell><div className="flex items-center gap-2"><SchemeDateInput className="w-40" value={billDate} disabled={!billingEnabled} onValueChange={(v) => setBillDate(v)} /><AdminMark mark={billDate ? "✓" : ""} /></div></Cell>
                </tr>
              ) : (
                <>
                  <tr>
                    <Cell><span className="font-medium">Billing Dates</span></Cell>
                    <Cell>—</Cell>
                    <Cell>
                      <div className="flex items-center gap-2">
                        <span className="text-xs text-muted-foreground">Same for all schemes?</span>
                        <NativeSelect className="w-24" value={sameForAll ? "yes" : "no"} disabled={!billingEnabled} onChange={(e) => setSameForAll(e.target.value === "yes")} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
                      </div>
                    </Cell>
                  </tr>
                  {sameForAll ? (
                    <tr>
                      <Cell><span className="pl-3 text-muted-foreground">All schemes</span></Cell>
                      <Cell>—</Cell>
                      <Cell><div className="flex items-center gap-2"><SchemeDateInput className="w-40" value={billDate} disabled={!billingEnabled} onValueChange={(v) => setBillDate(v)} /><AdminMark mark={billDate ? "✓" : ""} /></div></Cell>
                    </tr>
                  ) : (
                    instNums.map((n) => {
                      const so = plan.instances.find((i) => i.instanceNumber === n)?.soBillingDate ?? null;
                      return (
                        <tr key={n}>
                          <Cell><span className="pl-3 text-muted-foreground">Scheme {n}</span></Cell>
                          <Cell>{so ? formatDateShort(so) : "—"}</Cell>
                          <Cell><div className="flex items-center gap-2"><SchemeDateInput className="w-40" value={instDates[n] ?? ""} disabled={!billingEnabled} onValueChange={(v) => setInstDates((p) => ({ ...p, [n]: v }))} /><AdminMark mark={instDates[n] ? "✓" : ""} /></div></Cell>
                        </tr>
                      );
                    })
                  )}
                </>
              )}
              {prePlacementMax > 0 && (
                <tr>
                  <Cell><span className="font-medium">Pre-placement (days)</span></Cell>
                  <Cell>{plan.prePlacementDays != null ? `${plan.prePlacementDays} requested` : "—"}</Cell>
                  <Cell>
                    <div className="flex items-center gap-2">
                      <Input disabled={partBills && plan.billing?.locked} type="number" min="0" max={prePlacementMax} className="w-24" placeholder={`0–${prePlacementMax}`} value={adminPre} onChange={(e) => setAdminPre(e.target.value)} />
                      <span className="text-xs text-muted-foreground">Installments start from Billing Date + confirmed days</span>
                    </div>
                  </Cell>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {partBills && <SchemeBillFields plan={plan} rows={billRows} onChange={setBillRows} admin disabled={!billingEnabled} />}
        <div className="space-y-1.5">
          <Label>Remarks</Label>
          <Textarea value={remarks} onChange={(e) => setRemarks(e.target.value)} rows={2} placeholder="Optional" />
        </div>
        {error && <p className="text-sm text-destructive">{error}</p>}
        <p className="text-xs text-muted-foreground">
          {!coreComplete
            ? "Select Conversion Date, Booking Amount and Document to update the verification."
            : partBills
              ? "Dated bills create locked schedules. Undated bills remain pending; full enrollment still requires all prerequisites."
            : eligible
              ? "All conditions are met — Update will enroll the dealer."
              : billingEnabled
                ? "You can record a Billing Date and Update. The dealer enrolls only once Booking is Paid and the Document is Received."
                : "Booking must be Paid before a Billing Date can be recorded."}
        </p>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={mut.isPending || !coreComplete || (coverage ? !coverage.valid : false)} onClick={() => { setError(null); mut.mutate(); }}>{mut.isPending ? "Updating…" : "Update"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
