"use client";

import { useViewState } from "@/features/navigation/history";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { LinkPending } from "@/components/layout/link-pending";
import { LoadingStatus, TableSkeletonRows } from "@/components/layout/page-skeletons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { Plus, FileInput, Download, BarChart3, ChevronRight } from "lucide-react";
import { useAdminPermission } from "@/features/accounts/permission-ui";
import { useLabel } from "@/features/labels/label-ui";
import { SeasonalExportDialog } from "./seasonal-export-dialog";
import { api } from "@/lib/api-client";
import { cn, formatDate } from "@/lib/utils";
import { MONTH_NAMES, formatPeriod } from "@/lib/season-months";
import { useLabels } from "@/features/party-planning/party-labels";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Badge } from "@/components/ui/badge";
import { NativeSelect } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { PageHeader } from "@/components/layout/page-header";
import { TabHelp } from "@/components/layout/tab-help";
import { PlanStateBadge } from "./status-badge";
import { PlanColumnHeader } from "./plan-column-filter-header";
import { applyPlanFilters, planFilterKeys, planFilterOptions, type PlanFilterKey, type PlanFilters } from "./plan-column-filters";
import { SalesPlanBin } from "./sales-plan-bin";
import { PlanDetailsMenu } from "./plan-details-menu";
import { MonthlyPlansPanel } from "./monthly-plans-panel";
import { PLANNING_TYPE_LABELS, type PlanListItem, type PlanningType } from "./types";
import {
  CREATE_STATUSES, SUBMITTED_STATUSES, bySeasonNewestFirst, roleSections, AddFilterBar, PillNav, optionsFrom, type FilterDef, isOwnSection, OWN_SECTION } from "./plan-list-ui";

export type SalesMode = "create" | "view";
export type LifecycleFilter = "ACTIVE" | "CLOSED" | "DEACTIVATED" | "ALL"; // kept for MonthlyPlansPanel back-compat
type Tab = PlanningType;
type ViewSub = "SUBMITTED" | "APPROVED" | "HISTORY";

interface OfficerOption { id: string; name: string }
interface Options { officers: OfficerOption[] }
type OfficerScope = "single" | "multiple" | "all";

const TABS: Tab[] = ["SEASONAL", "MONTHLY", "YEARLY"];

/** An OPEN season from the Seasons master, as served by /api/planning/season-plans/open-seasons. */
interface OpenSeason {
  id: string; name: string; year: number; months: string[];
  period: { startMonth: number; startYear: number; endMonth: number; endYear: number } | null;
}
const periodText = (s: OpenSeason) => (s.period ? formatPeriod(s.period.startMonth, s.period.startYear, s.period.endMonth, s.period.endYear) : s.months.join(", "));
const monthYear = (m: number, y: number) => `${MONTH_NAMES[m - 1]} ${y}`;
const VIEW_SUBS: { value: ViewSub; label: string }[] = [
  { value: "SUBMITTED", label: "Submitted" },
  { value: "APPROVED", label: "Approved" },
  { value: "HISTORY", label: "Older Plans" },
];

/**
 * Sales Planning — one workspace with a [Create New Plan | View Plans] toggle.
 *  • Create New Plan: only editable (Draft / Returned / Rejected) plans, split into role sections.
 *  • View Plans: Submitted / Approved / History sub-tabs. History uses a dynamic "+ Add Filter".
 * Create New Plan shows the Monthly, Seasonal and Yearly files as three sections of one page (one Create New Plan button asks which plan to start);
 * View Plans keeps its Seasonal / Monthly / Yearly tabs. Rows are always newest-first.
 */
export function SalesPlanning({ role, userId, mode, territoryHref = null }: { role: Role; userId: string; mode: SalesMode; territoryHref?: string | null }) {
  const router = useRouter();
  const qc = useQueryClient();
  const isAdmin = isAdministrativeRole(role);
  const isOfficer = role === Role.SALES_OFFICER;
  const isManager = role === Role.REGIONAL_MANAGER;
  const isCreate = mode === "create";
  const roleKey = role as "SALES_OFFICER" | "REGIONAL_MANAGER" | "SUPER_ADMIN" | "CUSTOM_ADMIN";

  const [tab, setTab] = useViewState<Tab>("sales-planning.tab", "SEASONAL", "step");
  const [viewSub, setViewSub] = useViewState<ViewSub>("sales-planning.viewSub", "SUBMITTED", "step");
  const [officerFilter, setOfficerFilter] = useViewState("sales-planning.officerFilter", ""); // admin, non-history
  const [historyFilters, setHistoryFilters] = useViewState<Record<string, string[]>>("sales-planning.historyFilters", {});
  // Clickable column-header filters (Month / Sales Officer / State, by role). They only narrow the rows the role scope
  // already returned: OR within a column, AND across columns, and together with the existing tab/History controls.
  const [columnFilters, setColumnFilters] = useViewState<PlanFilters>("sales-planning.columnFilters", {});
  const filterKeys = useMemo(() => planFilterKeys(role), [role]);
  const [open, setOpen] = useState(false);

  // New Seasonal draft form.
  // Only an existing OPEN season (Seasons master) can be chosen, by its stable id; its period is shown read-only.
  const [seasonId, setSeasonId] = useState("");
  const L = useLabels({
    season: "sales_planning.create_seasonal.season", select: "sales_planning.create_seasonal.select_season", year: "sales_planning.create_seasonal.year",
    start: "sales_planning.create_seasonal.start_month", end: "sales_planning.create_seasonal.end_month", months: "sales_planning.create_seasonal.months",
    none: "sales_planning.create_seasonal.no_open_seasons", loading: "sales_planning.create_seasonal.loading", required: "sales_planning.create_seasonal.season_required",
    closed: "sales_planning.create_seasonal.season_closed", note: "sales_planning.create_seasonal.period_note",
  });
  const [scope, setScope] = useState<OfficerScope>("single");
  const [officerIds, setOfficerIds] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);

  // Group/scope plans + (for an RM) their own plans, unioned so "My Plans" is never missed.
  const { data: scopePlans, isLoading } = useQuery<PlanListItem[]>({
    queryKey: ["plans", "scope"],
    queryFn: () => api.get<PlanListItem[]>("/api/planning/season-plans"),
  });
  const { data: minePlans } = useQuery<PlanListItem[]>({
    queryKey: ["plans", "mine"],
    queryFn: () => api.get<PlanListItem[]>("/api/planning/season-plans?mine=true"),
    enabled: isManager,
  });
  const allPlans = useMemo(() => {
    const byId = new Map<string, PlanListItem>();
    for (const p of scopePlans ?? []) byId.set(p.id, p);
    for (const p of minePlans ?? []) byId.set(p.id, p);
    return [...byId.values()];
  }, [scopePlans, minePlans]);

  const { data: options } = useQuery<Options>({
    queryKey: ["import-options"],
    queryFn: () => api.get<Options>("/api/import/dealers/options"),
    enabled: isAdmin,
  });

  const isHistory = !isCreate && viewSub === "HISTORY";

  // Filter by plan type + bucket (Create / Submitted / Approved / History) + admin/history filters, newest-first.
  const rowsOf = useMemo(() => (type: Tab) => {
    const out = allPlans.filter((p) => {
      if (p.planningType !== type) return false;
      const lifecycle = p.lifecycleState ?? "ACTIVE";
      if (lifecycle === "DEACTIVATED") return false;
      if (isCreate) {
        if (!CREATE_STATUSES.includes(p.status)) return false;
      } else if (viewSub === "SUBMITTED") {
        if (!SUBMITTED_STATUSES.includes(p.status)) return false;
      } else if (viewSub === "APPROVED") {
        if (!(p.status === "APPROVED" && lifecycle === "ACTIVE")) return false;
      } else {
        // HISTORY = archived / closed plans.
        if (lifecycle !== "CLOSED" && lifecycle !== "DEACTIVATED") return false;
      }
      if (isHistory) {
        // Multi-select: OR within a filter (match any selected value); empty = no constraint.
        if (historyFilters.officer?.length && !historyFilters.officer.includes(p.officerId)) return false;
        if (historyFilters.season?.length && !historyFilters.season.includes(p.seasonName)) return false;
      } else if (isAdmin && officerFilter && p.officerId !== officerFilter) {
        return false;
      }
      return true;
    });
    // Seasonal / Yearly rows have no Month column, so the Month filter belongs to the Monthly tab only.
    const rowKeys = filterKeys.filter((key) => key !== "month");
    return applyPlanFilters(out, columnFilters, rowKeys).sort(bySeasonNewestFirst);
  }, [allPlans, isCreate, viewSub, isHistory, historyFilters, isAdmin, officerFilter, columnFilters, filterKeys]);
  const rows = useMemo(() => rowsOf(tab), [rowsOf, tab]);

  // Filter options come from the plans the caller already received for that plan type (their own role scope).
  const optionsOf = useMemo(() => (type: Tab): Record<PlanFilterKey, { value: string; label: string }[]> => {
    const typed = allPlans.filter((p) => p.planningType === type);
    return { month: [], officer: planFilterOptions(typed, "officer"), state: planFilterOptions(typed, "state") };
  }, [allPlans]);
  const filterOptions = useMemo(() => optionsOf(tab), [optionsOf, tab]);

  // Role sections (SO → own; RM → My + Team; Admin → all) with bucket-specific titles.
  const sectionLabels = isCreate
    ? { mine: "My Plans", team: "Team Plans", admin: "Draft Plans" }
    : viewSub === "SUBMITTED"
      ? { mine: "My Submitted Plans", team: "Team Submitted Plans", admin: "All Submitted Plans" }
      : viewSub === "APPROVED"
        ? { mine: "My Approved Plans", team: "Team Approved Plans", admin: "All Approved Plans" }
        : { mine: "My Plans", team: "Team Plans", admin: "All Plans" };
  const sections = roleSections(rows, roleKey, userId, sectionLabels);

  // History filter definitions (only the derivable ones — Season, Sales Officer, Year).
  const historyDefs: FilterDef[] = useMemo(() => {
    const base = allPlans.filter((p) => p.planningType === tab);
    return [
      { key: "season", label: "Season", options: optionsFrom(base, (p) => ({ id: p.seasonName, label: p.seasonName })) },
      // Sales Officer is filtered from its column header on View Plans (including Older Plans), so it is not repeated here.
    ];
  }, [allPlans, tab]);

  const canCreateSeasonal = isCreate && (isAdmin || isOfficer || isManager);
  const canCreateMonthly = isCreate && (isAdmin || isOfficer); // the same rule as the Monthly panel's own create flow
  const [choosing, setChoosing] = useState(false); // "Monthly Plan or Seasonal Plan?"
  const [monthlySignal, setMonthlySignal] = useState(0); // opens the Monthly creation flow
  const [monthlyCount, setMonthlyCount] = useState<number | null>(null);
  const [openFiles, setOpenFiles] = useViewState<Record<string, boolean>>("sales-planning.openFiles", {}); // every plan-file section starts collapsed
  const toggleFiles = (id: string) => setOpenFiles((m) => ({ ...m, [id]: !m[id] }));
  const C = useLabels({
    create: "sales_planning.create.button", chooseTitle: "sales_planning.create.choose_title", chooseHelp: "sales_planning.create.choose_help",
    monthly: "sales_planning.create.choose_monthly", monthlyHelp: "sales_planning.create.choose_monthly_help", monthlyUnavailable: "sales_planning.create.choose_monthly_unavailable",
    seasonal: "sales_planning.create.choose_seasonal", seasonalHelp: "sales_planning.create.choose_seasonal_help", cancel: "sales_planning.create.cancel",
    secMonthly: "sales_planning.create.section.monthly", secMonthlyHelp: "sales_planning.create.section.monthly_help",
    secSeasonal: "sales_planning.create.section.seasonal", secSeasonalHelp: "sales_planning.create.section.seasonal_help",
    secYearly: "sales_planning.create.section.yearly", secYearlyHelp: "sales_planning.create.section.yearly_help",
    subtitleCreate: "sales_planning.create.subtitle", subtitleView: "sales_planning.view.subtitle",
  });
  // Export Seasonal Plan: administrators with the Sales Planning export grant (Super Admin always). The server re-checks.
  const importGranted = useAdminPermission("planImport");
  const exportGranted = useAdminPermission("salesPlanning", "export");
  const canExport = isAdmin && exportGranted;
  const exportLabel = useLabel("sales_planning.export.button");
  const territoryLabel = useLabel("territory.action.openTerritoryPlan");
  const [exportOpen, setExportOpen] = useState(false);
  const { data: openSeasons, isLoading: seasonsLoading, refetch: refetchSeasons } = useQuery<OpenSeason[]>({
    queryKey: ["open-seasons"],
    queryFn: () => api.get<OpenSeason[]>("/api/planning/season-plans/open-seasons"),
    enabled: open && canCreateSeasonal,
    staleTime: 0,
  });
  const chosen = openSeasons?.find((x) => x.id === seasonId) ?? null;

  const createMut = useMutation({
    mutationFn: () =>
      api.post<{ ids: string[]; id: string | null }>("/api/planning/season-plans", {
        seasonId,
        ...(isAdmin ? { officerScope: scope, officerIds: scope === "all" ? undefined : officerIds } : {}),
      }),
    onSuccess: (res) => {
      setOpen(false);
      if (res.ids?.length === 1 && res.id) router.push(`/planning/${res.id}`);
      else qc.invalidateQueries({ queryKey: ["plans"] });
    },
    onError: async (e) => {
      // If the season was closed (or removed) while the popup was open, say so and drop it from the list.
      const fresh = (await refetchSeasons()).data;
      if (fresh && !fresh.some((x) => x.id === seasonId)) { setSeasonId(""); setError(L.closed); } else setError((e as Error).message);
    },
  });

  function openCreate() {
    setSeasonId("");
    setScope("single"); setOfficerIds([]); setError(null); setOpen(true);
  }
  function submit() {
    setError(null);
    if (!seasonId || !chosen) return setError(L.required);
    if (isAdmin && scope !== "all" && officerIds.length === 0) return setError("Select at least one Sales Officer.");
    createMut.mutate();
  }


  return (
    <div className="space-y-5">
      <PageHeader
        pinned={isCreate ? false : "desktop"} // Create New Plan: the page info scrolls away and each plan-file section's own heading is the pinned element instead. View Plans: pinned on computers only
        crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Sales Planning" }]}
        title="Sales Planning"
        subtitle={isCreate ? C.subtitleCreate : C.subtitleView}
        actions={
          (isAdmin || isManager || territoryHref) ? (
            <div className="flex flex-wrap gap-2">
              {(isAdmin || isManager) && <SalesPlanBin role={role} />}
              {isAdmin && isCreate && importGranted && (
                <Button variant="outline" asChild>
                  <Link href="/planning/sales/import"><FileInput className="h-4 w-4" /> Import Seasonal Plan</Link>
                </Button>
              )}
              {/* Export has its own permission (Sales Planning → Export); it never depends on the Import grant. */}
              {canExport && (
                <Button variant="outline" onClick={() => setExportOpen(true)}>
                  <Download className="h-4 w-4" /> {exportLabel}
                </Button>
              )}
              {/* Everyone: admins open the first state, a Regional Manager / Sales Officer their own state. */}
              {territoryHref && (
                <Button variant="outline" asChild>
                  <Link href={territoryHref}><BarChart3 className="h-4 w-4" /> {territoryLabel}</Link>
                </Button>
              )}
            </div>
          ) : undefined
        }
      />
      {canExport && <SeasonalExportDialog open={exportOpen} onOpenChange={setExportOpen} />}
      {isLoading && <LoadingStatus>Loading sales plans…</LoadingStatus>}

      {/* Level 1 — Create New Plan | Additional Plan | View Plans; on Create New Plan the officer filter and the one Create New Plan button share this row. */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PillNavLinks isCreate={isCreate} createHref="/planning/sales" viewHref="/planning/sales/plans" />
        {isCreate && (
          <div className="flex flex-wrap items-center gap-2" data-create-controls>
            {isAdmin && (
              <NativeSelect
                className="w-56"
                options={[{ value: "", label: "All Sales Officers" }, ...(options?.officers ?? []).map((o) => ({ value: o.id, label: o.name }))]}
                value={officerFilter}
                onChange={(e) => setOfficerFilter(e.target.value)}
              />
            )}
            {(canCreateSeasonal || canCreateMonthly) && <Button onClick={() => setChoosing(true)} data-create-new-plan><Plus className="h-4 w-4" /> {C.create}</Button>}
          </div>
        )}
      </div>

      {/* Level 2 — Plan Type (View only): Submitted | Approved | Older Plans */}
      {!isCreate && (
        <div className="space-y-1.5 rounded-lg border bg-muted/20 p-3">
          <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Plan Type</div>
          <div className="flex flex-wrap items-center gap-3">
            <PillNav value={viewSub} onChange={setViewSub} items={VIEW_SUBS} />
            <TabHelp className="basis-full" k={viewSub === "SUBMITTED" ? "tab_help.view_plans.submitted" : viewSub === "APPROVED" ? "tab_help.view_plans.approved" : "tab_help.view_plans.history"} />
            {isHistory && <AddFilterBar defs={historyDefs} value={historyFilters} onChange={setHistoryFilters} />}
          </div>
        </div>
      )}

      {isCreate ? (
        <>
          {/* Create New Plan: the three plan files on one page — Monthly, Seasonal, Yearly — with ONE Create New Plan button that asks which plan to start. */}
          <FileSection id="monthly" title={C.secMonthly} help={C.secMonthlyHelp} count={monthlyCount} open={!!openFiles.monthly} onToggle={() => toggleFiles("monthly")}>
            <MonthlyPlansPanel role={role} userId={userId} mode={mode} subView="CREATE" officerFilter={officerFilter} historyFilters={historyFilters} columnFilters={columnFilters} onColumnFiltersChange={setColumnFilters} filterKeys={filterKeys} hideCreateButton createSignal={monthlySignal} onCount={setMonthlyCount} />
          </FileSection>
          {(["SEASONAL", "YEARLY"] as const).map((type) => (
            <FileSection key={type} id={type.toLowerCase()} title={type === "SEASONAL" ? C.secSeasonal : C.secYearly} help={type === "SEASONAL" ? C.secSeasonalHelp : C.secYearlyHelp}
              count={isLoading ? null : rowsOf(type).length} open={!!openFiles[type.toLowerCase()]} onToggle={() => toggleFiles(type.toLowerCase())}>
              <div className="space-y-6">
                {roleSections(rowsOf(type), roleKey, userId, sectionLabels).map((sec) => (
                  <PlanSection key={sec.key} own={isOwnSection(roleKey, sec.key)} title={sec.title} showTitle rows={sec.rows} isOfficer={isOfficer} loading={isLoading} filterKeys={filterKeys} filters={columnFilters} onFilters={setColumnFilters} options={optionsOf(type)} />
                ))}
              </div>
            </FileSection>
          ))}
          <Dialog open={choosing} onOpenChange={setChoosing}>
            <DialogContent className="max-w-md">
              <DialogHeader><DialogTitle>{C.chooseTitle}</DialogTitle></DialogHeader>
              <p className="text-sm text-muted-foreground">{C.chooseHelp}</p>
              <div className="grid gap-2" role="group" aria-label={C.chooseTitle}>
                <button type="button" disabled={!canCreateMonthly} data-choose="monthly" onClick={() => { setChoosing(false); setMonthlySignal((n) => n + 1); }}
                  className="rounded-md border p-3 text-left hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60">
                  <div className="font-medium">{C.monthly}</div>
                  <div className="text-xs text-muted-foreground">{canCreateMonthly ? C.monthlyHelp : C.monthlyUnavailable}</div>
                </button>
                <button type="button" disabled={!canCreateSeasonal} data-choose="seasonal" onClick={() => { setChoosing(false); openCreate(); }}
                  className="rounded-md border p-3 text-left hover:bg-accent disabled:cursor-not-allowed disabled:opacity-60">
                  <div className="font-medium">{C.seasonal}</div>
                  <div className="text-xs text-muted-foreground">{C.seasonalHelp}</div>
                </button>
              </div>
              <DialogFooter><Button variant="outline" onClick={() => setChoosing(false)}>{C.cancel}</Button></DialogFooter>
            </DialogContent>
          </Dialog>
        </>
      ) : (
        <>
          {/* View Plans keeps its file layout: Seasonal / Monthly / Yearly */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex gap-1 border-b">
              {TABS.map((t) => (
                <button
                  key={t}
                  onClick={() => setTab(t)}
                  className={`border-b-2 px-3 py-2 text-sm font-medium transition-colors ${tab === t ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                >
                  {PLANNING_TYPE_LABELS[t]}
                </button>
              ))}
            </div>
          </div>
          {tab === "MONTHLY" ? (
            <MonthlyPlansPanel role={role} userId={userId} mode={mode} subView={viewSub} officerFilter={officerFilter} historyFilters={historyFilters} columnFilters={columnFilters} onColumnFiltersChange={setColumnFilters} filterKeys={filterKeys} />
          ) : (
            <div className="space-y-6">
              {sections.map((sec) => (
                <PlanSection key={sec.key} own={isOwnSection(roleKey, sec.key)} title={sec.title} showTitle rows={sec.rows} isOfficer={isOfficer} loading={isLoading} filterKeys={filterKeys} filters={columnFilters} onFilters={setColumnFilters} options={filterOptions} />
              ))}
            </div>
          )}
        </>
      )}

      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader><DialogTitle>Create Seasonal Plan</DialogTitle></DialogHeader>
          <div className="space-y-4">
            <div className="space-y-3">
              <div className="space-y-1.5">
                <Label>{L.season}</Label>
                <NativeSelect
                  aria-label={L.season}
                  placeholder={seasonsLoading ? L.loading : L.select}
                  options={(openSeasons ?? []).map((x) => ({ value: x.id, label: `${x.name} · ${periodText(x)}` }))}
                  value={seasonId}
                  disabled={seasonsLoading || (openSeasons?.length ?? 0) === 0}
                  onChange={(e) => { setSeasonId(e.target.value); setError(null); }}
                />
                {!seasonsLoading && openSeasons && openSeasons.length === 0 && <p role="status" className="text-sm text-muted-foreground">{L.none}</p>}
              </div>
              {chosen && (
                <div className="space-y-2" data-testid="season-period">
                  <div className="grid grid-cols-3 gap-3 text-sm">
                    <div className="space-y-1"><Label>{L.year}</Label><p className="rounded-md border bg-muted/40 px-3 py-1.5" data-testid="season-year">{chosen.year}</p></div>
                    <div className="space-y-1"><Label>{L.start}</Label><p className="rounded-md border bg-muted/40 px-3 py-1.5" data-testid="season-start">{chosen.period ? monthYear(chosen.period.startMonth, chosen.period.startYear) : "—"}</p></div>
                    <div className="space-y-1"><Label>{L.end}</Label><p className="rounded-md border bg-muted/40 px-3 py-1.5" data-testid="season-end">{chosen.period ? monthYear(chosen.period.endMonth, chosen.period.endYear) : "—"}</p></div>
                  </div>
                  <p className="text-xs text-muted-foreground"><span className="font-medium">{L.months}:</span> {chosen.months.join(" → ")}</p>
                  <p className="text-xs text-muted-foreground">{L.note}</p>
                </div>
              )}
            </div>

            {isAdmin && (
              <div className="space-y-2 border-t pt-3">
                <Label>Sales Officer</Label>
                <NativeSelect
                  options={[{ value: "single", label: "Single Officer" }, { value: "multiple", label: "Multiple Officers" }, { value: "all", label: "All Officers" }]}
                  value={scope}
                  onChange={(e) => { setScope(e.target.value as OfficerScope); setOfficerIds([]); }}
                />
                {scope === "single" && (
                  <NativeSelect
                    placeholder="Select a Sales Officer…"
                    options={(options?.officers ?? []).map((o) => ({ value: o.id, label: o.name }))}
                    value={officerIds[0] ?? ""}
                    onChange={(e) => setOfficerIds(e.target.value ? [e.target.value] : [])}
                  />
                )}
                {scope === "multiple" && (
                  <div className="max-h-40 space-y-1 overflow-auto rounded-md border p-2">
                    {(options?.officers ?? []).map((o) => (
                      <label key={o.id} className="flex items-center gap-2 text-sm">
                        <input type="checkbox" className="h-4 w-4" checked={officerIds.includes(o.id)} onChange={(e) => setOfficerIds((prev) => (e.target.checked ? [...prev, o.id] : prev.filter((id) => id !== o.id)))} />
                        {o.name}
                      </label>
                    ))}
                  </div>
                )}
                {scope === "all" && <p className="text-xs text-muted-foreground">A draft will be created (or reopened) for every active Sales Officer.</p>}
              </div>
            )}

            <p className="text-xs text-muted-foreground">One Seasonal Plan per officer, per season + year. If a draft already exists it will be reopened — never duplicated.</p>
            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
            <Button onClick={submit} disabled={createMut.isPending || seasonsLoading || (openSeasons?.length ?? 0) === 0}>{createMut.isPending ? "Creating…" : "Create"}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/** [Create New Plan | Additional Plan | View Plans] — the same order on all three screens (each is its own route). */
export function PillNavLinks({ isCreate, createHref = "/planning/sales", viewHref = "/planning/sales/plans", additional = false }: { isCreate?: boolean; createHref?: string; viewHref?: string; additional?: boolean }) {
  const L = { create: useLabel("sales_planning.nav.create"), view: useLabel("sales_planning.nav.view"), additional: useLabel("sales_planning.nav.additional") };
  return (
    <div className="inline-flex rounded-md border bg-background p-0.5 text-sm">
      <Link href={createHref} data-sales-nav="create" className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-medium ${isCreate && !additional ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{L.create}<LinkPending className="ml-0" /></Link>
      <Link href="/planning/sales/additional" data-sales-nav="additional" className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-medium ${additional ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{L.additional}<LinkPending className="ml-0" /></Link>
      <Link href={viewHref} data-sales-nav="view" className={`inline-flex items-center gap-1.5 rounded px-3 py-1.5 font-medium ${!isCreate && !additional ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground"}`}>{L.view}<LinkPending className="ml-0" /></Link>
    </div>
  );
}

/**
 * One plan-file section of Create New Plan (Monthly / Seasonal / Yearly). Collapsed until its heading is clicked. The heading (title, what it holds, file count) is sticky
 * inside its own section, so while scrolling through Monthly files the Monthly heading stays pinned and the Seasonal heading takes over when its section arrives.
 * The content stays mounted while collapsed (hidden), so the Monthly creation flow can still open from the shared Create New Plan button.
 */
function FileSection({ id, title, help, count, open, onToggle, children }: { id: string; title: string; help: string; count: number | null; open: boolean; onToggle: () => void; children: React.ReactNode }) {
  const files = useLabels({ one: "sales_planning.create.section.file_one", many: "sales_planning.create.section.file_many" });
  return (
    <section className="space-y-3" aria-labelledby={`plan-files-${id}`} data-plan-files={id} data-open={open || undefined}>
      <button type="button" onClick={onToggle} aria-expanded={open} aria-controls={`plan-files-body-${id}`}
        className="sticky top-0 z-10 flex w-full items-center gap-2 rounded-md border bg-background/95 px-3 py-2 text-left shadow-sm backdrop-blur hover:bg-accent/60">
        <ChevronRight aria-hidden="true" className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", open && "rotate-90")} />
        <span className="min-w-0 flex-1">
          <span id={`plan-files-${id}`} className="block text-base font-semibold">{title}</span>
          <span className="block text-xs text-muted-foreground">{help}</span>
        </span>
        {count != null && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium tabular-nums" data-file-count>{(count === 1 ? files.one : files.many).replace("{n}", String(count))}</span>}
      </button>
      <div id={`plan-files-body-${id}`} hidden={!open}>{children}</div>
    </section>
  );
}

/** One role section (heading + table) for Seasonal / Yearly plan rows. */
function PlanSection({ title, showTitle, rows, isOfficer, loading, filterKeys, filters, onFilters, options, own = false }: {
  title: string; showTitle: boolean; rows: PlanListItem[]; isOfficer: boolean; loading: boolean; own?: boolean;
  filterKeys: PlanFilterKey[]; filters: PlanFilters; onFilters: (next: PlanFilters) => void;
  options: Record<PlanFilterKey, { value: string; label: string }[]>;
}) {
  return (
    <div className="space-y-2" data-plan-section={own ? "own" : undefined}>
      {showTitle && <h3 className={cn("text-sm font-semibold", own && OWN_SECTION.heading)}>{title}</h3>}
      <div className={cn("rounded-lg border bg-background", own && OWN_SECTION.box)}>
        <Table numbered>
          <TableHeader>
            <TableRow>
              <TableHead>Season</TableHead>
              {!isOfficer && <PlanColumnHeader column="officer" label="Sales Officer" keys={filterKeys} options={options.officer} filters={filters} onChange={onFilters} />}
              <PlanColumnHeader column="state" label="State" keys={filterKeys} options={options.state} filters={filters} onChange={onFilters} />
              <TableHead>Territory</TableHead>
              <TableHead>Version</TableHead>
              <TableHead>Status</TableHead>
              <TableHead>Last saved</TableHead>
              <TableHead className="text-right">Open</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {loading ? (
              <TableSkeletonRows serial rows={4} widths={[ "w-24", ...(isOfficer ? [] : ["w-28"]), "w-10", "w-20", "w-8", "w-16", "w-28", "w-14"]}
                numeric={[false, ...(isOfficer ? [] : [false]), false, false, false, false, false, true]} />
            ) : rows.length === 0 ? (
              <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">No plans here.</TableCell></TableRow>
            ) : (
              rows.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="font-medium">{p.seasonName}</TableCell>
                  {!isOfficer && <TableCell>{p.officerName}</TableCell>}
                  <TableCell>{p.groupName ? <Badge variant="secondary">{p.groupName}</Badge> : <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell>{p.territory ?? <span className="text-muted-foreground">—</span>}</TableCell>
                  <TableCell>
                    v{p.version}{p.versionName ? ` · ${p.versionName}` : ""}
                    {p.source === "IMPORT" && <Badge variant="muted" className="ml-1">Imported</Badge>}
                  </TableCell>
                  <TableCell><PlanStateBadge status={p.status} lifecycleState={p.lifecycleState} /></TableCell>
                  <TableCell className="text-muted-foreground">{formatDate(p.lastSavedAt)}</TableCell>
                  <TableCell className="text-right"><div className="flex items-center justify-end gap-1"><Button asChild variant="outline" size="sm"><Link href={`/planning/${p.id}`}>Open<LinkPending className="ml-0" /></Link></Button>{p.planningType !== "ADDITIONAL" && <PlanDetailsMenu plan={{ ...p, kind: p.planningType }} />}</div></TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}
