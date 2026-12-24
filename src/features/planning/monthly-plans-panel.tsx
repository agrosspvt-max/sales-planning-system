"use client";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { monthLabel, type MonthIdentity } from "@/lib/season-calendar";

import { useEffect, useMemo, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useMutation, useQuery } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { Plus } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatDate } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { NativeSelect } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { PlanStateBadge } from "./status-badge";
import { OtherVersionMonths } from "./other-version-months";
import { PlanDetailsMenu } from "./plan-details-menu";
import { PlanColumnHeader } from "./plan-column-filter-header";
import { applyPlanFilters, planFilterOptions, type PlanFilterKey, type PlanFilters } from "./plan-column-filters";
import type { PlanListItem, PlanStatus } from "./types";
import type { SalesMode } from "./sales-planning";
import { CREATE_STATUSES, SUBMITTED_STATUSES, roleSections, yearOf, seasonIndexOf, isOwnSection, OWN_SECTION } from "./plan-list-ui";

export type MonthlySubView = "CREATE" | "SUBMITTED" | "APPROVED" | "HISTORY";

interface MonthlyPlanRow extends MonthIdentity {
  id: string;
  seasonPlanId: string;
  seasonMonthId: string;
  seasonName: string;
  monthName: string;
  monthOrder: number;
  officerId: string;
  officerName: string;
  territory: string | null;
  groupName: string | null;
  status: PlanStatus;
  lifecycleState: string;
  lastSavedAt: string;
  updatedAt: string;
}
interface MonthInfo extends MonthIdentity {
  id: string;
  name: string;
  order: number;
  status: string;
  monthlyPlan: { id: string; status: PlanStatus } | null;
  otherVersion: { id: string; version: number; status: PlanStatus } | null;
}
interface SeasonMonthsResp {
  seasonPlanId: string;
  seasonName: string;
  seasonId: string;
  approved: boolean;
  months: MonthInfo[];
}

// Fetch every relevant status once; slice by sub-view client-side (Create / Submitted / Approved / History).
const ALL_STATUSES = "DRAFT,RETURNED,REJECTED,PENDING_RM,PENDING_ADMIN,APPROVED";
// A month already submitted or approved can't be re-created (only reopened if editable).
const OCCUPYING: PlanStatus[] = ["PENDING_RM", "PENDING_ADMIN", "APPROVED"];

/** Newest-first for monthly rows: latest season, then latest month (Dec → Nov → …), then last updated. */
function byMonthlyNewestFirst(a: MonthlyPlanRow, b: MonthlyPlanRow): number {
  const ya = yearOf(a.seasonName), yb = yearOf(b.seasonName);
  if (ya !== yb) return yb - ya;
  const sa = seasonIndexOf(a.seasonName), sb = seasonIndexOf(b.seasonName);
  if (sa !== sb) return sb - sa;
  if (a.calendarYear && b.calendarYear && a.calendarMonth && b.calendarMonth) {
    const delta = b.calendarYear * 12 + b.calendarMonth - a.calendarYear * 12 - a.calendarMonth;
    if (delta) return delta;
  }
  if (a.monthOrder !== b.monthOrder) return b.monthOrder - a.monthOrder;
  return (b.updatedAt ?? "").localeCompare(a.updatedAt ?? "");
}

/**
 * Monthly tab — first-class Monthly Plans, driven by the parent's sub-view. Create offers "Create New
 * Monthly Plan"; the buckets (Create / Submitted / Approved / History) and role sections match the
 * Seasonal/Yearly tabs. Reuses the seasonal approval lifecycle via the monthly-plan service.
 */
export function MonthlyPlansPanel({
  role,
  userId,
  mode,
  subView,
  officerFilter,
  historyFilters = {},
  columnFilters = {},
  onColumnFiltersChange = () => {},
  filterKeys = [],
  hideCreateButton = false,
  createSignal = 0,
  onCount,
}: {
  role: Role;
  userId: string;
  mode: SalesMode;
  subView: MonthlySubView;
  officerFilter: string;
  historyFilters?: Record<string, string[]>;
  columnFilters?: PlanFilters;
  onColumnFiltersChange?: (next: PlanFilters) => void;
  filterKeys?: PlanFilterKey[];
  /** Create New Plan has one shared button (it asks Monthly or Seasonal), so this panel's own button is hidden there… */
  hideCreateButton?: boolean;
  /** …and each increase of this number opens the Monthly creation flow instead. */
  createSignal?: number;
  /** Reports how many plan files this panel lists (Create New Plan shows it on the collapsed Monthly heading). */
  onCount?: (n: number) => void;
}) {
  const router = useRouter();
  const isAdmin = isAdministrativeRole(role);
  const isOfficer = role === Role.SALES_OFFICER;
  const isCreate = mode === "create";
  const isHistory = subView === "HISTORY";
  const roleKey = role as "SALES_OFFICER" | "REGIONAL_MANAGER" | "SUPER_ADMIN" | "CUSTOM_ADMIN";

  const { data: plans, isLoading } = useQuery<MonthlyPlanRow[]>({
    queryKey: ["monthly-plans", ALL_STATUSES],
    queryFn: () => api.get<MonthlyPlanRow[]>(`/api/planning/monthly-plans?status=${ALL_STATUSES}`),
  });

  const rows = useMemo(() => {
    const out = (plans ?? []).filter((p) => {
      const lifecycle = p.lifecycleState ?? "ACTIVE";
      if (lifecycle === "DEACTIVATED") return false;
      if (subView === "CREATE") { if (!CREATE_STATUSES.includes(p.status)) return false; }
      else if (subView === "SUBMITTED") { if (!SUBMITTED_STATUSES.includes(p.status)) return false; }
      else if (subView === "APPROVED") { if (!(p.status === "APPROVED" && lifecycle === "ACTIVE")) return false; }
      else { if (lifecycle !== "CLOSED" && lifecycle !== "DEACTIVATED") return false; }
      if (isHistory) {
        if (historyFilters.officer?.length && !historyFilters.officer.includes(p.officerId)) return false;
        if (historyFilters.season?.length && !historyFilters.season.includes(p.seasonName)) return false;
      } else if (isAdmin && officerFilter && p.officerId !== officerFilter) {
        return false;
      }
      return true;
    });
    // Role-allowed header filters (Month / Sales Officer / State): narrow within the rows the role scope returned.
    return applyPlanFilters(out, columnFilters, filterKeys).sort(byMonthlyNewestFirst);
  }, [plans, subView, isHistory, historyFilters, isAdmin, officerFilter, columnFilters, filterKeys]);

  // Options come from the monthly plans this caller already received (their own role scope).
  const filterOptions = useMemo<Record<PlanFilterKey, { value: string; label: string }[]>>(() => ({
    month: planFilterOptions(plans ?? [], "month"),
    officer: planFilterOptions(plans ?? [], "officer"),
    state: planFilterOptions(plans ?? [], "state"),
  }), [plans]);

  const sectionLabels = subView === "CREATE"
    ? { mine: "My Plans", team: "Team Plans", admin: "Draft Plans" }
    : subView === "SUBMITTED"
      ? { mine: "My Submitted Plans", team: "Team Submitted Plans", admin: "All Submitted Plans" }
      : subView === "APPROVED"
        ? { mine: "My Approved Plans", team: "Team Approved Plans", admin: "All Approved Plans" }
        : { mine: "My Plans", team: "Team Plans", admin: "All Plans" };
  const sections = roleSections(rows, roleKey, userId, sectionLabels);
  useEffect(() => { if (!isLoading) onCount?.(rows.length); }, [rows.length, isLoading, onCount]);

  // ---- Create New Monthly Plan dialog ----
  const [open, setOpen] = useState(false);
  const [seasonPlanId, setSeasonPlanId] = useState("");
  const [error, setError] = useState<string | null>(null);

  // Approved seasonal plans are the only valid parents (Step 1).
  const { data: seasonPlans } = useQuery<PlanListItem[]>({
    queryKey: ["plans"],
    queryFn: () => api.get<PlanListItem[]>("/api/planning/season-plans"),
    enabled: open,
  });
  const approvedSeasonal = useMemo(
    () =>
      (seasonPlans ?? []).filter(
        (p) =>
          p.planningType === "SEASONAL" &&
          p.status === "APPROVED" &&
          (p.lifecycleState ?? "ACTIVE") === "ACTIVE" &&
          p.isActiveVersion &&
          (!(isAdmin && officerFilter) || p.officerId === officerFilter),
      ),
    [seasonPlans, isAdmin, officerFilter],
  );

  // Step 2: months of the chosen seasonal plan.
  const { data: monthsData, isFetching: monthsLoading } = useQuery<SeasonMonthsResp>({
    queryKey: ["season-plan-months", seasonPlanId],
    queryFn: () => api.get<SeasonMonthsResp>(`/api/planning/season-plans/${seasonPlanId}/months`),
    enabled: open && !!seasonPlanId,
  });

  const createMut = useMutation({
    mutationFn: (seasonMonthId: string) =>
      api.post<{ id: string; reopened: boolean }>("/api/planning/monthly-plans", { seasonPlanId, seasonMonthId }),
    onSuccess: (res) => {
      setOpen(false);
      router.push(`/planning/monthly/${res.id}`);
    },
    onError: (e) => setError((e as Error).message),
  });

  function openCreate() {
    setSeasonPlanId("");
    setError(null);
    setOpen(true);
  }

  const canCreate = isCreate && (isAdmin || isOfficer);
  const lastSignal = useRef(createSignal);
  useEffect(() => {
    if (createSignal !== lastSignal.current) { lastSignal.current = createSignal; if (canCreate) openCreate(); }
  });

  return (
    <div className="space-y-4">
      {!hideCreateButton && <div className="flex items-center justify-end">
        {canCreate && (
          <Button onClick={openCreate}>
            <Plus className="h-4 w-4" /> Create New Monthly Plan
          </Button>
        )}
      </div>}

      <div className="space-y-6">
        {sections.map((sec) => (
          <div key={sec.key} className="space-y-2" data-plan-section={isOwnSection(roleKey, sec.key) ? "own" : undefined}>
            <h3 className={cn("text-sm font-semibold", isOwnSection(roleKey, sec.key) && OWN_SECTION.heading)}>{sec.title}</h3>
            <div className={cn("rounded-lg border bg-background", isOwnSection(roleKey, sec.key) && OWN_SECTION.box)}>
              <Table numbered>
                <TableHeader>
                  <TableRow>
                    <TableHead>Season</TableHead>
                    <PlanColumnHeader column="month" label="Month" keys={filterKeys} options={filterOptions.month} filters={columnFilters} onChange={onColumnFiltersChange} />
                    {!isOfficer && <PlanColumnHeader column="officer" label="Sales Officer" keys={filterKeys} options={filterOptions.officer} filters={columnFilters} onChange={onColumnFiltersChange} />}
                    <PlanColumnHeader column="state" label="State" keys={filterKeys} options={filterOptions.state} filters={columnFilters} onChange={onColumnFiltersChange} />
                    <TableHead>Territory</TableHead>
                    <TableHead>Status</TableHead>
                    <TableHead>Last saved</TableHead>
                    <TableHead className="text-right">Open</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {isLoading ? (
                    <TableRow><TableCell colSpan={8}><Skeleton className="h-6 w-full" /></TableCell></TableRow>
                  ) : sec.rows.length === 0 ? (
                    <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">No plans here.</TableCell></TableRow>
                  ) : (
                    sec.rows.map((p) => (
                      <TableRow key={p.id}>
                        <TableCell className="font-medium">{p.seasonName}</TableCell>
                        <TableCell>{p.monthName}</TableCell>
                        {!isOfficer && <TableCell>{p.officerName}</TableCell>}
                        <TableCell>{p.groupName ? <Badge variant="secondary">{p.groupName}</Badge> : <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell>{p.territory ?? <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell><PlanStateBadge status={p.status} lifecycleState={p.lifecycleState} /></TableCell>
                        <TableCell className="text-muted-foreground">{formatDate(p.lastSavedAt)}</TableCell>
                        <TableCell className="text-right">
                          <div className="flex items-center justify-end gap-1"><Button asChild variant="outline" size="sm"><Link href={`/planning/monthly/${p.id}`}>Open</Link></Button><PlanDetailsMenu plan={{ ...p, kind: "MONTHLY" }} /></div>
                        </TableCell>
                      </TableRow>
                    ))
                  )}
                </TableBody>
              </Table>
            </div>
          </div>
        ))}
      </div>

      {/* Create New Monthly Plan — Step 1 season, Step 2 month, + Add Month. */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Create New Monthly Plan</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label>Approved Seasonal Plan</Label>
              <NativeSelect
                placeholder="Choose an approved seasonal plan…"
                options={approvedSeasonal.map((p) => ({
                  value: p.id,
                  label: isOfficer ? p.seasonName : `${p.seasonName} — ${p.officerName}`,
                }))}
                value={seasonPlanId}
                onChange={(e) => {
                  setSeasonPlanId(e.target.value);
                  setError(null);
                }}
              />
              {approvedSeasonal.length === 0 && (
                <p className="text-xs text-muted-foreground">No approved seasonal plans available yet.</p>
              )}
            </div>

            {seasonPlanId && (
              <div className="space-y-2 border-t pt-3">
                <Label>Month</Label>
                {monthsLoading ? (
                  <Skeleton className="h-9 w-full" />
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {(monthsData?.months ?? []).map((m) => {
                      const occupied = m.otherVersion || (m.monthlyPlan && OCCUPYING.includes(m.monthlyPlan.status));
                      return (
                        <Button
                          key={m.id}
                          variant="outline"
                          size="sm"
                          disabled={!!occupied || createMut.isPending}
                          title={occupied ? "A submitted/approved monthly plan already exists for this month." : undefined}
                          onClick={() => createMut.mutate(m.id)}
                        >
                          {monthLabel(m)}
                          {m.otherVersion ? ` · ${m.otherVersion.status} (v${m.otherVersion.version})` : m.monthlyPlan ? ` · ${m.monthlyPlan.status}` : ""}
                        </Button>
                      );
                    })}

                  </div>
                )}
                <OtherVersionMonths months={monthsData?.months ?? []} />
                <p className="text-xs text-muted-foreground">
                  Each Monthly Plan covers exactly one month. Choosing a month opens it directly.
                </p>
              </div>
            )}

            {error && <p className="text-sm text-destructive">{error}</p>}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={() => setOpen(false)}>Close</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>


    </div>
  );
}
