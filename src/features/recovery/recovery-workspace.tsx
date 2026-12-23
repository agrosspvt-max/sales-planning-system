"use client";

import { useViewState } from "@/features/navigation/history";
import { AutosaveStatus } from "@/features/planning/autosave-status";
import { applySavedMonth, applySavedWeek, recoveryDealerCompleted, weekPlanCovered, type WeekValues } from "@/lib/recovery-plan-cache";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { formatDMY, formatDateTimeDMY } from "@/lib/date-format";
import { refreshProgress, canRestartRefresh, type SyncProgress } from "@/features/tally/progress";
import { TallyChangeHistory } from "@/features/tally/change-history";


import { DealerTableBody as TableBody } from "@/features/dealers/dealer-table-ui";
import { DealerName } from "@/features/dealers/dealer-name-ui";
import { useRouter } from "next/navigation";
import { createPortal } from "react-dom";
import { matchesDealerTagFilter, parseDealerTagFilter, type RecoveryDealerFilter } from "./quality";
import { DealerTagFilter } from "./dealer-tag-filter";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { Ban, Save, Lock, Unlock, Info, RefreshCw, CheckCircle2, Send } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn, formatDate } from "@/lib/utils";
import { lastPaymentDisplay } from "@/lib/last-payment-display";
import type { ReceiptPoint } from "@/lib/last-payment";
import { LastPaymentInfo, type PaymentHistory } from "./last-payment-info";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { WorkspaceHeader } from "@/components/layout/workspace-header";
import { Table, TableCell, TableHeader, TableRow } from "@/components/ui/table";
import { SectionColgroup } from "@/components/ui/table-group";
import { Th, LabelSectionHeaderRow, useLabel, type LabelSection } from "@/features/labels/label-ui";
import { StatusBadge } from "@/features/planning/status-badge";
import { DealerProgressBar, NoPlanDialog, type StatusCounts } from "@/features/planning/dealer-completion";
import { DealerPlanningStatus } from "@/features/planning/dealer-status";
import { AfterLeavingSave, rereadPlan, writeSavedPlan } from "@/features/planning/leaving-saves";
import { useAutosaveMap } from "@/features/planning/use-autosave-map";
import { recoveryMonthTotals, weekViewFigures, weekViewTotals, weekRangeLabel } from "./recovery-calc";
import { AdminEditBar, EditPlanButton, ChangeReviewDialog } from "@/features/planning/admin-edit-ui";
import { RecoveryActions } from "./recovery-actions";
import { RecoveryHistory } from "./recovery-history";
import type { PlanStatus } from "@/features/planning/types";
import type { CnRequestCurrentDisplayStatus } from "@/lib/cn-request";
import { CreateRequestDialog } from "@/features/cn-requests/cn-requests-page";

/** Month View → Actual Total Recovery (Actual Running Recovery): a green band (header, every row, total) so the column reads apart from its neighbours. */
const ACTUAL_TOTAL_HEAD = "border-x-2 border-emerald-500 bg-emerald-100 text-emerald-900 font-semibold dark:bg-emerald-900/40 dark:text-emerald-100";
const ACTUAL_TOTAL_CELL = "border-x-2 border-emerald-500 bg-emerald-50 text-emerald-900 dark:bg-emerald-950/40 dark:text-emerald-100";

interface RecoveryDealer {
  dealerId: string;
  dealerName: string;
  inactive: boolean;
  tags: string[];
  cnRequestStatus: CnRequestCurrentDisplayStatus | null;
  outstanding: number;
  overdue: number;
  due: number;
  running: number;
  // Opening balances for the month (frozen after the first import) + Daybook-derived business values.
  outstandingTillDate: number;
  runningTillDate: number;
  srCr: number;
  liveRecovery: number;
  // "Last Payment" (informational): latest Day Book Receipt date ("YYYY-MM-DD") + that row's Credit Amount.
  lastPaymentDate: string | null;
  lastPaymentAmount: number | null;
  lastPaymentUnavailableReason?: string | null;
  recentPayments?: ReceiptPoint[];
  /** Receipts collected per business week of this month (excludes SR/CR). */
  receiptsByWeek?: Record<number, number>;
  /** Day Book SR/CR credit notes per business week of this month. */
  srCrByWeek?: Record<number, number>;
  paymentHistoryThroughDate?: string | null;
  // DERIVED: Live Recovery + SR/CR − (Due + Overdue). Auto-refreshes from Daybook or Aging changes.
  actualRunningRecovery: number;
  monthRecoveryPlan: number;
  monthRunningRecovery: number;
  noPlan: boolean;
  noPlanReason: string | null;
  noPlanReasonDetail: string | null;
  completed: boolean;
  weeks: Record<number, WeekValues>;
  // Month's Due split across the four business weeks by invoice due date. Week View shows the
  // selected week's slice; Month View continues to show the aggregate `due`.
  dueByWeek: Record<number, number>;
  // Change tracking vs the previous snapshot (aging-derived business data only).
  prevAging: { outstanding: number; overdue: number; due: number; running: number } | null;
  changed: boolean;
  // Kept in the plan but absent from the newest Aging snapshot → shown values are the last known.
  missingInLatestAging?: boolean;
}
interface LastRefresh {
  at: string;
  businessWeek: number;
  outstandingIncreased: number;
  outstandingDecreased: number;
  newDealers: number;
  removedDealers: number;
  outstandingDelta: number;
}
interface WeekLock {
  weekNo: number;
  startDay: number;
  endDay: number;
  auto: boolean; // date-based lock (this week has ended, or has not started)
  notStarted?: boolean; // a future week
  overridden: boolean; // admin has set a manual override
  locked: boolean; // EFFECTIVE state (override wins over date rule)
}
interface RecoveryDetail {
  id: string;
  seasonMonthId?: string;
  /** Chronological sort key of this plan's month. */
  monthSort?: number;
  /** Every month of this plan's season (for the Month filter). */
  seasonMonths?: { id: string; name: string; sort: number }[];
  status: PlanStatus;
  officerId: string;
  officerName: string;
  seasonName: string;
  monthName: string;
  cutoffDate: string;
  agingAsOf?: string;
  tallyObservedAt?: string | null;
  tallySyncAvailable?: boolean;
  tallySync?: SyncProgress | null;
  weeklyEditEnabled: boolean;
  monthEditable: boolean;
  weekEditable: boolean;
  canAdminEdit?: boolean;
  weekCount: number;
  currentWeek: number;
  weekLocks: WeekLock[];
  /** Weeks the Sales Officer submitted (a tick; no approval). */
  weekSubmissions?: { weekNo: number; submittedAt: string; submittedBy: string | null }[];
  // Global "Enable Due Recovery Validation" setting (default true). When false, the Due↔Running row lock
  // is disabled — Running Recovery Plan is editable immediately with no threshold check/warning.
  dueValidation: boolean;
  lastRefresh: LastRefresh | null;
  dealers: RecoveryDealer[];
}

type Tab = "month" | "week" | "history";
const money = (n: number) => new Intl.NumberFormat("en-IN", { maximumFractionDigits: 0 }).format(Math.round(n));
const pct = (n: number) => `${Math.round(n * 100)}%`;

/** The fixed No-Plan reasons for Recovery Planning. "Other" requires a custom detail. */
export const RECOVERY_NO_PLAN_REASONS = ["CN not updated", "Sales Return Not updated", "Showing interest only", "Payment not updated", "Other"];

/** Info icon + tooltip showing a dealer's No-Plan reason (and the custom detail when "Other"). Shown to
 *  every role (Sales Officer / RM / Admin) — it is display-only and never gates editing. */
function NoPlanInfo({ reason, detail }: { reason: string | null; detail: string | null }) {
  if (!reason) return null;
  const tip = `Reason: ${reason}${reason === "Other" && detail ? `\nDetails: ${detail}` : ""}`;
  return (
    <span title={tip} aria-label={tip} className="ml-1 inline-flex cursor-help align-middle text-muted-foreground hover:text-foreground">
      <Info className="h-3.5 w-3.5" />
    </span>
  );
}

/** Dynamic column-header dates (aging cutoff / previous month-end): full DD/MM/YYYY like every other date. */
const ddmm = (d: Date | string) => formatDMY(d);
/** DD/MM/YYYY for the Last Payment date (the "YYYY-MM-DD" string is re-ordered as text — no timezone shift). */
const ddmmyyyy = (isoDate: string) => formatDMY(isoDate.slice(0, 10));
/** The opening balance is outstanding through the last calendar day of the previous month. */
const previousMonthEndDdMm = (cutoff: Date | string) => {
  const shown = formatDMY(cutoff);
  if (shown === "—") return shown;
  const [, month, year] = shown.split("/").map(Number);
  return formatDMY(new Date(Date.UTC(year, month - 1, 0)));
};
/** Second header line showing a dynamic date under a (still label-editable) column title. */
function DateSuffix({ date }: { date: string }) {
  return <span className="block text-[10px] font-normal normal-case text-muted-foreground">{date}</span>;
}

/** Dealer-level latest Receipt display shared by Month and Week View. Both views receive the same fields from
 * the Recovery detail response, so changing the selected week can never change this value. When there is no
 * eligible receipt but the dealer still owes money (Current Outstanding > 0), a display-only fallback label
 * is shown instead of the dash; a real receipt (from any later Daybook/Historical import) always replaces it. */
function LastPaymentCell({ date, amount, outstanding, unavailableReason, history }: { date: string | null; amount: number | null; outstanding: number; unavailableReason?: string | null; history: PaymentHistory }) {
  const display = lastPaymentDisplay({ date, amount, outstanding });
  const fallbackLabel = useLabel("recovery.lastPaymentFallback");
  return (
    <TableCell className="text-right">
      <div className="flex items-center justify-end gap-1">
        {display.kind === "real" ? (
          <div className="flex flex-col items-end leading-tight">
            <span className="tabular-nums">{ddmmyyyy(display.date)}</span>
            <span className="text-[10px] font-medium tabular-nums text-success">{money(display.amount)}</span>
          </div>
        ) : display.kind === "fallback" ? (
          <span className="tabular-nums text-yellow-600">{fallbackLabel}</span>
        ) : (
          <span className="text-muted-foreground" title={unavailableReason ?? undefined}>—</span>
        )}
        <LastPaymentInfo {...history} unavailableReason={unavailableReason} />
      </div>
    </TableCell>
  );
}

/**
 * Row-level Due↔Running lock (independent per dealer). Mirrors the backend rules:
 *  - Running Recovery Plan is editable only once Due Recovery Plan ≥ threshold (Overdue + Due). While Due
 *    is below the threshold and Running is still empty, Running is disabled and a warning is shown.
 *  - Due Recovery Plan locks as soon as Running has a value; it unlocks when Running is cleared.
 *  - Running with a value stays editable (so it can always be cleared/adjusted, avoiding a lock trap).
 * Skipped entirely in admin-edit mode so a Super Admin can freely correct values.
 */
function rowLockState(plan: number, running: number, threshold: number, adminMode: boolean, dueValidation: boolean): { runningDisabled: boolean; dueLocked: boolean; showWarning: boolean } {
  // Disabled globally (admin setting OFF) or in admin-edit mode → no lock at all: both fields editable.
  if (adminMode || !dueValidation) return { runningDisabled: false, dueLocked: false, showWarning: false };
  const dueValid = plan >= threshold;
  return {
    runningDisabled: !dueValid && running === 0,
    dueLocked: running > 0,
    showWarning: plan > 0 && !dueValid,
  };
}

/**
 * Business-aware change delta for receivables: a DECREASE is good (green), an increase is bad (red).
 * The main value stays in the normal theme color; only the small delta is coloured. Theme-safe.
 */
function Delta({ value }: { value: number }) {
  if (Math.round(value) === 0) return null;
  const good = value < 0;
  return (
    <div className={cn("text-[10px] font-medium tabular-nums", good ? "text-success" : "text-destructive")}>
      {good ? "▼" : "▲"} {value < 0 ? "-" : "+"}{money(Math.abs(value))}
    </div>
  );
}

/**
 * Percentage badge for Actual Running Recovery: ARR expressed as a percentage of the dealer's Running
 * Recovery Plan. Positive → green (▲), negative → red (▼). The ARR VALUE itself is unchanged; this only
 * decorates it. No badge when there is no plan to compare against (base 0) or the percentage rounds to 0.
 */
function PctDelta({ value, base }: { value: number; base: number }) {
  if (!base) return null;
  const p = (value / base) * 100;
  if (Math.abs(Math.round(p * 10)) === 0) return null; // < 0.05% → nothing meaningful to show
  const good = p > 0;
  return (
    <div className={cn("text-[10px] font-medium tabular-nums", good ? "text-success" : "text-destructive")}>
      {good ? "▲" : "▼"} {p < 0 ? "-" : ""}{Math.abs(p).toFixed(1)}%
    </div>
  );
}

/** An aging value with an optional change delta underneath (vs the previous snapshot). */
function AgingCell({ value, prev, credit = false }: { value: number; prev: number | null | undefined; credit?: boolean }) {
  return (
    <div className="text-right tabular-nums">
      <div className={credit && value < 0 ? "text-success" : undefined} title={credit && value < 0 ? "Credit / advance balance" : undefined}>{money(value)}</div>
      {prev != null && <Delta value={value - prev} />}
    </div>
  );
}

type RecoveryMonthOption = Pick<RecoveryDetail, "id" | "officerId" | "monthName" | "seasonName" | "seasonMonthId" | "monthSort" | "status">;
const statusText = (status: string) => status.charAt(0) + status.slice(1).toLowerCase();

export function RecoveryWorkspace({ id, role, userId, initialView = "month", initialTag }: {
  id: string; role: Role; userId: string; initialView?: "month" | "week"; initialTag?: string;
}) {
  const router = useRouter();
  const [tab, setTab] = useViewState<Tab>("recovery-workspace.tab", initialView, "step");
  // Dealer Tag filter: multi-select (any of the ticked tags); kept in the URL as ?tag=LEGAL,DEFAULTER when switching months.
  const [dealerTags, setDealerTags] = useViewState<RecoveryDealerFilter[]>("recovery-workspace.dealerTags", () => parseDealerTagFilter(initialTag));
  const monthPlans = useQuery({
    queryKey: ["recovery-workspace-months"],
    queryFn: () => api.get<RecoveryMonthOption[]>("/api/recovery/plans"),
  });
  const [requestedAt, setRequestedAt] = useState<string | null>(null);
  // The open Month/Week view hands its "start admin edit" here so Edit Plan sits in the header row.
  const [startAdminEdit, setStartAdminEdit] = useState<(() => void) | null>(null);
  // Week View renders its week selector here, in the same row as the Month / Dealer Tag filters.
  const [weekTarget, setWeekTarget] = useState<HTMLDivElement | null>(null);
  const registerAdminEdit = useCallback<RegisterAdminEdit>((start) => setStartAdminEdit(() => start), []);
  const { data, isLoading, error: loadError, refetch } = useQuery<RecoveryDetail>({
    queryKey: ["recovery-plan", id],
    queryFn: () => api.get(`/api/recovery/plans/${id}`),
    refetchInterval: (query) => query.state.data?.tallySyncAvailable
      ? refreshProgress(query.state.data.tallySync, requestedAt).busy ? 5000 : 30000 : false,
  });
  const refresh = useMutation({
    mutationFn: () => api.post<{ queued: boolean; requestedAt: string }>("/api/tally/refresh", {planId:id}),
    onSuccess: (result) => { setRequestedAt(result.requestedAt); void refetch(); },
  });
  const restart = useMutation({
    mutationFn: () => api.post<{ requestedAt: string }>("/api/tally/restart", { jobId: data?.tallySync?.job?.id }),
    onSuccess: (result) => { setRequestedAt(result.requestedAt); void refetch(); },
  });
  if ((loadError as { status?: number } | null)?.status === 404) {
    return <p role="alert" className="p-4 text-sm text-muted-foreground">{(loadError as Error).message}</p>;
  }
  if (isLoading || !data) return <Skeleton className="h-64 w-full" />;
  const sync = refreshProgress(data.tallySync, requestedAt);

  const activeDealers = data.dealers.filter((dealer) => !dealer.inactive);
  const visibleDealers = data.dealers.filter((dealer) => matchesDealerTagFilter(dealer, dealerTags));
  // Month filter: every month of this officer's recovery plans plus this season's months without a plan
  // (listed, not selectable), in calendar order.
  const officerPlans = (monthPlans.data ?? []).filter((plan) => plan.officerId === data.officerId);
  if (!officerPlans.some((plan) => plan.id === id)) officerPlans.push({ id, officerId: data.officerId, monthName: data.monthName, seasonName: data.seasonName, seasonMonthId: data.seasonMonthId, monthSort: data.monthSort, status: data.status });
  const plansPerMonth = new Map<string, number>();
  for (const plan of officerPlans) plansPerMonth.set(plan.seasonMonthId ?? plan.id, (plansPerMonth.get(plan.seasonMonthId ?? plan.id) ?? 0) + 1);
  const monthChoices: { value: string; label: string; sort: number; disabled?: boolean }[] = [
    ...officerPlans.map((plan) => ({
      value: plan.id,
      label: `${plan.monthName} · ${plan.seasonName}${(plansPerMonth.get(plan.seasonMonthId ?? plan.id) ?? 0) > 1 ? ` (${statusText(plan.status)})` : ""}`,
      sort: plan.monthSort ?? 0,
    })),
    ...(data.seasonMonths ?? [])
      .filter((month) => !officerPlans.some((plan) => plan.seasonMonthId === month.id))
      .map((month) => ({ value: `month:${month.id}`, label: `${month.name} · ${data.seasonName} — no plan`, sort: month.sort, disabled: true })),
  ].sort((a, b) => a.sort - b.sort || a.label.localeCompare(b.label));
  const remaining = activeDealers.filter((d) => !d.noPlan && !d.completed);
  const noPlanDealers = activeDealers.filter((d) => d.noPlan && !d.completed);
  const counts: StatusCounts = {
    completed: activeDealers.filter((d) => d.completed).length,
    noPlan: noPlanDealers.length,
    remaining: remaining.length,
    total: activeDealers.length,
  };

  const tabs: { key: Tab; label: string }[] = [
    { key: "month", label: "Month View" },
    { key: "week", label: "Week View" },
    { key: "history", label: "History" },
  ];

  const gridTab = tab === "month" || tab === "week";
  return (
    // Month/Week grid tabs: the ROOT is the single scroll region (definite viewport height, both axes).
    // The upper section scrolls UP and completely off (it is not pinned vertically); only the dealer table's
    // own sticky header + sticky first column pin against this same scroller. History flows normally.
    <div className={cn(gridTab ? "h-[calc(100dvh-5.5rem)] space-y-4 overflow-auto md:h-[calc(100dvh-6.5rem)]" : "space-y-4")}>
      {/*
        Upper section (slim header, progress, tabs). On the
        grid tabs it is `sticky left-0` ONLY — so horizontal table scrolling never drags it sideways, while it
        still scrolls fully off the top vertically. Nothing here stays pinned to the top of the viewport.
      */}
      <div className={cn("space-y-4", gridTab && "sticky left-0 z-10 bg-background")}>
        {/* One slim row: Back · Officer · Month · status · actions · ⓘ. Season, cutoff and the Tally
            refresh controls live in the info dialog so the grid gets the space. */}
        <WorkspaceHeader
          backTo="/planning/recovery"
          kind="Recovery Planning"
          title={`${data.officerName} · ${data.monthName}`}
          status={<StatusBadge status={data.status} />}
          actions={<>
            {gridTab && startAdminEdit && <EditPlanButton onClick={startAdminEdit} />}
            <RecoveryActions
              id={id}
              status={data.status}
              officerId={data.officerId}
              role={role}
              userId={userId}
              remainingCount={remaining.length}
              totalDealers={data.dealers.length}
              noPlanDealers={noPlanDealers.map((d) => ({ dealerId: d.dealerId, dealerName: d.dealerName, noPlanReason: d.noPlanReason, noPlanReasonDetail: d.noPlanReasonDetail }))}
            />
          </>}
          infoTitle="Recovery plan details"
          details={[
            { label: "Sales officer", value: data.officerName },
            { label: "Season", value: data.seasonName },
            { label: "Month", value: data.monthName },
            { label: "Cutoff", value: data.tallyObservedAt ? formatDateTimeDMY(data.tallyObservedAt) : formatDate(data.cutoffDate) },
            { label: "Status", value: <StatusBadge status={data.status} /> },
          ]}
          indicator={data.tallySyncAvailable && sync.busy
            ? <span role="status" title={sync.message} aria-label={sync.message}><RefreshCw className="h-4 w-4 animate-spin text-muted-foreground" /></span>
            : null}
        >
          {data.tallySyncAvailable && (
            <div className="space-y-2">
              <p className="font-medium">Tally</p>
              <p className="text-muted-foreground">{data.tallyObservedAt ? `Tally data read ${formatDateTimeDMY(data.tallyObservedAt)}` : "Waiting for the first verified Tally update"}</p>
              <div className="flex flex-wrap items-center gap-2">
                <Button variant="outline" disabled={refresh.isPending} onClick={() => refresh.mutate()}><RefreshCw className="mr-2 h-4 w-4"/>Refresh from Tally</Button>
                <TallyChangeHistory planId={id} />
                {role === Role.SUPER_ADMIN && canRestartRefresh(data.tallySync?.job) &&
                  <Button variant="outline" disabled={restart.isPending} onClick={() => restart.mutate()}>Restart refresh</Button>}
              </div>
              <p role="status" aria-live="polite">{sync.message}</p>
              {(refresh.error || restart.error) && <p role="alert" className="text-destructive">{(refresh.error || restart.error)?.message}</p>}
            </div>
          )}
        </WorkspaceHeader>

        <DealerProgressBar counts={counts} />

        <div className="flex items-center gap-1 border-b">
          {tabs.map((t) => (
            <button key={t.key} onClick={() => setTab(t.key)} className={cn("border-b-2 px-3 py-2 text-sm font-medium transition-colors", tab === t.key ? "border-primary text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              {t.label}
            </button>
          ))}
        </div>
        {/* Month + Dealer Tag filters live in the left-pinned upper section, so a wide table never drags them sideways. */}
        {tab !== "history" && (
          <div className="flex flex-wrap items-end gap-3">
            <label className="flex flex-col gap-1 text-sm">Month
              <select className="h-9 rounded-md border border-input bg-background px-2" value={id} onChange={(event) => {
                const query = new URLSearchParams({ view: tab, tag: dealerTags.join(",") });
                router.push(`/planning/recovery/${encodeURIComponent(event.target.value)}?${query}`);
              }}>
                {monthChoices.map((choice) => <option key={choice.value} value={choice.value} disabled={choice.disabled}>{choice.label}</option>)}
              </select>
              {monthPlans.isError && <span role="status">Other months could not be loaded.</span>}
            </label>
            <DealerTagFilter value={dealerTags} onChange={setDealerTags} />
            {tab === "week" && <div ref={setWeekTarget} className="contents" />}
            {!visibleDealers.length && <p className="self-end text-sm text-muted-foreground">No dealers match this filter.</p>}
          </div>
        )}
      </div>

      {tab === "month" && <AfterLeavingSave saveKey={monthSaveKey(data.id)}><MonthView visibleDealers={visibleDealers} key={data.id + data.status} detail={data} role={role} userId={userId} onAdminEditAvailable={registerAdminEdit} /></AfterLeavingSave>}
      {tab === "week" && <WeekView visibleDealers={visibleDealers} key={data.id + data.status} detail={data} isAdmin={isAdministrativeRole(role)} canSubmit={isAdministrativeRole(role) || userId === data.officerId} onAdminEditAvailable={registerAdminEdit} weekTarget={weekTarget} />}
      {tab === "history" && <RecoveryHistory id={id} role={role} />}
    </div>
  );
}

/* ------------------------------- Month View ------------------------------- */

type RegisterAdminEdit = (start: (() => void) | null) => void;

/** Offers this view's "start admin edit" to the header's Edit Plan button while editing is allowed and not already on. */
function useHeaderEditPlan(available: boolean, enter: () => void, register: RegisterAdminEdit) {
  const enterRef = useRef(enter);
  useEffect(() => { enterRef.current = enter; });
  useEffect(() => {
    if (!available) return;
    register(() => enterRef.current());
    return () => register(null);
  }, [available, register]);
}

/** What each grid saves to — a grid opens again only after its own last save has ended (see AfterLeavingSave). */
const monthSaveKey = (planId: string) => `recovery-month|${planId}`;
const weekSaveKey = (planId: string, weekNo: number) => `recovery-week|${planId}|${weekNo}`;

/** The editable numbers of a loaded recovery plan: the month's, and one week's. */
const monthValues = (detail: RecoveryDetail): Record<string, { plan: number; running: number }> =>
  Object.fromEntries(detail.dealers.map((d) => [d.dealerId, { plan: d.monthRecoveryPlan, running: d.monthRunningRecovery }]));
const weekValues = (detail: RecoveryDetail, weekNo: number): Record<string, WeekEdit> => Object.fromEntries(detail.dealers.map((d) => {
  const w = d.weeks[weekNo] ?? { weekRecoveryPlan: 0, weekRunningRecovery: 0 };
  return [d.dealerId, { plan: w.weekRecoveryPlan, running: w.weekRunningRecovery, noPlan: !!w.weekNoPlan }];
}));
const dealerNameOf = (detail: RecoveryDetail, dealerId: string) => detail.dealers.find((d) => d.dealerId === dealerId)?.dealerName ?? "";

function MonthView({ detail, visibleDealers, role, userId, onAdminEditAvailable }: { detail: RecoveryDetail; visibleDealers: RecoveryDealer[]; role: Role; userId: string; onAdminEditAvailable: RegisterAdminEdit }) {
  const qc = useQueryClient();
  const editable = detail.monthEditable;
  const [cnRequestDealer, setCnRequestDealer] = useState<RecoveryDealer | null>(null);
  const canRequestCn = role === Role.SALES_OFFICER || role === Role.REGIONAL_MANAGER;
  const cnLabels = {
    underProcess: useLabel("cn_requests.processing.tab"),
    request: useLabel("recovery.requestCn"),
    lastCn: useLabel("recovery.cnStatus.lastCn"),
    requestRaised: useLabel("recovery.cnStatus.requestRaised"),
    noPlan: useLabel("col.noPlan"),
    rejected: useLabel("recovery.cnStatus.rejected"),
    cnWorkingSent: useLabel("recovery.cnStatus.cnWorkingSent"),
    postedInLedger: useLabel("recovery.cnStatus.postedInLedger"),
    returnedFromLedger: useLabel("recovery.cnStatus.returnedFromLedger"),
  };
  const cnStatusPresentation = (status: CnRequestCurrentDisplayStatus | null) => {
    if (status === "UNDER_PROCESS") return { label: cnLabels.underProcess, color: "text-warning" };
    if (status === "SUBMITTED") return { label: cnLabels.requestRaised, color: "text-blue-600 dark:text-blue-400" };
    if (status === "REJECTED") return { label: cnLabels.rejected, color: "text-destructive" };
    if (status === "ACCEPTED_NOT_POSTED") return { label: cnLabels.cnWorkingSent, color: "text-warning" };
    if (status === "POSTED_IN_LEDGER") return { label: cnLabels.postedInLedger, color: "text-success" };
    if (status === "RETURNED_FROM_LEDGER") return { label: cnLabels.returnedFromLedger, color: "text-destructive" };
    return null;
  };
  // Current Outstanding uses the aging cutoff (a Tally sync's own as-of date when Tally supplied it); the
  // opening balance's Outstanding Till label uses the preceding month-end of the plan cutoff.
  const cutoffDdMm = ddmm(detail.agingAsOf ?? detail.cutoffDate);
  const tillDdMm = previousMonthEndDdMm(detail.cutoffDate);
  // Admin Edit Mode: staged overlay, separate from the officer autosave path.
  const canAdminEdit = !!detail.canAdminEdit;
  const [adminMode, setAdminMode] = useState(false);
  const [adminEdits, setAdminEdits] = useState<Record<string, { plan: number; running: number }>>({});
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);

  const initial = useMemo(() => monthValues(detail), [detail]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const seed = useMemo(() => initial, [detail.id]);

  const persist = async (keys: string[], snap: Record<string, { plan: number; running: number }>) => {
    const entries = keys.map((dealerId) => ({ dealerId, monthRecoveryPlan: snap[dealerId]?.plan ?? 0, monthRunningRecovery: snap[dealerId]?.running ?? 0 }));
    const res = await api.patch<{ dealers?: { dealerId: string; monthRecoveryPlan: number; monthRunningRecovery: number }[] }>(`/api/recovery/plans/${detail.id}/month`, { entries });
    // The response carries the stored values: update the cached plan (values + Completed status) instead of re-reading the whole plan. The editable grid is
    // seeded once per plan, so this never overwrites newer local edits. (An older server without `dealers` → the previous full refresh.)
    if (res?.dealers) await writeSavedPlan<RecoveryDetail>(qc, ["recovery-plan", detail.id], (cached) => applySavedMonth(cached, res.dealers!));
    else qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] });
  };
  const { values, saving, failed: saveFailed, error: saveError, pending: savePending, update, flush, adopt } = useAutosaveMap<{ plan: number; running: number }>(seed, persist, {
    saveKey: monthSaveKey(detail.id),
    title: `Recovery Plan · ${detail.officerName} · ${detail.monthName}`,
    describe: (dealerId, v) => {
      const base = initial[dealerId] ?? { plan: 0, running: 0 };
      return `${dealerNameOf(detail, dealerId)} · ${[
        ...(base.plan !== v.plan ? [`Month Recovery Plan: ${base.plan} → ${v.plan}`] : []), ...(base.running !== v.running ? [`Month Running Recovery: ${base.running} → ${v.running}`] : []),
      ].join(", ")}`;
    },
    canEdit: () => editable,
    reread: () => rereadPlan(qc, ["recovery-plan", detail.id]),
  });

  const [noPlanFor, setNoPlanFor] = useState<RecoveryDealer | null>(null);
  const noPlanMut = useMutation({
    mutationFn: (vars: { dealerId: string; noPlan: boolean; reason?: string; reasonDetail?: string }) => api.post(`/api/recovery/plans/${detail.id}/dealers/${vars.dealerId}/no-plan`, vars),
    onSuccess: () => { setNoPlanFor(null); qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] }); },
  });

  const valFor = (dealerId: string) => (adminMode ? adminEdits[dealerId] ?? initial[dealerId] ?? { plan: 0, running: 0 } : values[dealerId] ?? { plan: 0, running: 0 });
  const set = (dealerId: string, field: "plan" | "running", raw: string) => {
    const n = Math.max(0, Number(raw) || 0);
    if (adminMode) {
      setAdminEdits((prev) => { const cur = prev[dealerId] ?? initial[dealerId] ?? { plan: 0, running: 0 }; return { ...prev, [dealerId]: { ...cur, [field]: n } }; });
      return;
    }
    const cur = values[dealerId] ?? { plan: 0, running: 0 };
    update(dealerId, { ...cur, [field]: n });
  };
  const enterAdminMode = () => { setAdminEdits(initial); setAdminError(null); setAdminMode(true); };
  useHeaderEditPlan(canAdminEdit && !adminMode, enterAdminMode, onAdminEditAvailable);
  const cancelAdminMode = () => { setAdminMode(false); setAdminEdits({}); setAdminError(null); };
  const adminChanges = () => {
    const out: { dealerName: string; fieldName: string; oldValue: number; newValue: number }[] = [];
    for (const d of detail.dealers) {
      const base = initial[d.dealerId] ?? { plan: 0, running: 0 };
      const cur = adminEdits[d.dealerId] ?? base;
      if (base.plan !== cur.plan) out.push({ dealerName: d.dealerName, fieldName: "Month Recovery Plan", oldValue: base.plan, newValue: cur.plan });
      if (base.running !== cur.running) out.push({ dealerName: d.dealerName, fieldName: "Month Running Recovery", oldValue: base.running, newValue: cur.running });
    }
    return out;
  };
  const adminSave = async (reason: string) => {
    const entries: { dealerId: string; monthRecoveryPlan: number; monthRunningRecovery: number }[] = [];
    const changed: Record<string, { plan: number; running: number }> = {};
    for (const d of detail.dealers) {
      const base = initial[d.dealerId] ?? { plan: 0, running: 0 };
      const cur = adminEdits[d.dealerId] ?? base;
      if (base.plan === cur.plan && base.running === cur.running) continue;
      changed[d.dealerId] = cur;
      entries.push({ dealerId: d.dealerId, monthRecoveryPlan: cur.plan, monthRunningRecovery: cur.running });
    }
    setAdminSaving(true); setAdminError(null);
    try {
      await api.post(`/api/recovery/plans/${detail.id}/admin-edit`, { view: "month", entries, reason });
      // The open grid keeps its own numbers: give it the ones just stored. Edit mode ends after the re-read, so the next edit starts from the new plan.
      adopt(changed);
      const fresh = await rereadPlan<RecoveryDetail>(qc, ["recovery-plan", detail.id]);
      if (fresh) adopt(monthValues(fresh));
      setAdminMode(false); setAdminEdits({}); setReviewOpen(false);
    } catch (e) { setAdminError((e as Error).message); }
    finally { setAdminSaving(false); }
  };

  // Deliberately derived in the client from the live edit map: this makes the summary move with
  // each keystroke, while keeping totals out of the persisted Recovery Plan data.
  // Reuses the shared roll-up. Behaviour preserved: the workspace keeps summing per-dealer ratios for
  // Recovery % ("sumOfRatios") and reads the live edit map for each dealer's plan/running.
  const totals = useMemo(
    // Total Running Recovery % = Σ Running Recovery Plan ÷ Σ Running O/S Bills × 100 (NOT the sum of
    // per-dealer percentages, which over-counts, e.g. 338%). Row-level % is unchanged.
    () => recoveryMonthTotals(visibleDealers, (d) => valFor(d.dealerId), "ratioOfSums"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleDealers, values, adminMode, adminEdits],
  );

  // Excel-style column sections — follows the handwritten business workflow EXACTLY (visual only).
  // Dealer(frozen) → Outstanding → Overdue → Due → Recovery Plan → Running O/S Bills →
  // Running Recovery Plan → Recovery % → Results.
  // "Total Recovery Plan" (Results, purple) now sits immediately AFTER "Recovery %" — i.e. right after the
  // green Recovery Progress block — instead of at the far right. One Action column closes the table:
  // Request CN and No Plan side by side, on every plan status.
  const monthSections: LabelSection[] = [
    // Dealer & Closing spans 3: Current Outstanding + Outstanding Till + Last Payment (informational).
    { labelKey: "recovery.section.dealerClosing", span: 3, tone: "blue" },
    // "Recovery Planning" now spans 4 (Overdue, Due, Due + Overdue, Recovery Plan) and uses the requested
    // header colour #FF3445.
    { labelKey: "recovery.section.recoveryPlanning", span: 4, tone: "amber", color: "#FF3445" },
    { labelKey: "recovery.section.recoveryProgress", span: 3, tone: "green" },
    { labelKey: "recovery.section.results", span: 1, tone: "purple" },
    { labelKey: "recovery.section.daybook", span: 3, tone: "slate" },
    // Action: one column holding Request CN and No Plan.
    { labelKey: "recovery.section.action", span: 1, tone: "slate" },
  ];

  return (
    // Normal flow inside the workspace's single scroll region: the grid scrolls WITH the page (the upper
    // section can leave the viewport), and the table's own sticky header/first column pin to that scroller.
    <div className="space-y-2">
      {adminMode && <AdminEditBar onDone={() => setReviewOpen(true)} onCancel={cancelAdminMode} disabled={adminSaving} />}
      <ChangeReviewDialog
        open={reviewOpen}
        title={`Recovery Plan · ${detail.officerName} · Month`}
        subtitle={`${detail.seasonName} · ${detail.monthName}`}
        changes={adminMode ? adminChanges() : []}
        saving={adminSaving}
        error={adminError}
        onConfirm={(reason) => { void adminSave(reason); }}
        onClose={() => setReviewOpen(false)}
      />
      {editable && (
        <div className="sticky left-0 flex items-center justify-end gap-3 text-sm text-muted-foreground">
          <AutosaveStatus saving={saving} failed={saveFailed} error={saveError} pending={savePending} />
          <Button size="sm" variant="outline" onClick={() => void flush().catch(() => undefined)} disabled={saving}><Save className="h-4 w-4" /> Save</Button>
        </div>
      )}
      <div className="w-max min-w-full rounded-lg border bg-background">
        <Table stickyFirstColumn stickyHeader externalScroll>
          {/* Excel-style sections (visual only — column ORDER reflows to the business layout; data,
              fields and calculations are unchanged). */}
          <SectionColgroup leading={1} sections={monthSections} />
          <TableHeader>
            <LabelSectionHeaderRow leading={1} sections={monthSections} />
            <TableRow>
              <Th labelKey="col.dealer" className="min-w-[160px]" />
              <Th labelKey="recovery.currentOutstanding" className="text-right" suffix={<DateSuffix date={cutoffDdMm} />} />
              <Th labelKey="recovery.outstandingTillDate" className="text-right text-muted-foreground" suffix={<DateSuffix date={tillDdMm} />} />
              {/* Last Payment — informational; immediately after Outstanding Till (Month View only). */}
              <Th labelKey="recovery.lastPayment" className="text-right text-muted-foreground" />
              <Th labelKey="recovery.overdue" className="text-right" />
              <Th labelKey="recovery.due" className="text-right" />
              <Th labelKey="recovery.dueOverdue" className="text-right" />
              <Th labelKey="recovery.recoveryPlan" className="text-center" />
              <Th labelKey="recovery.runningOsBills" className="text-right" />
              <Th labelKey="recovery.runningRecoveryPlan" className="text-center" />
              <Th labelKey="recovery.recoveryPct" className="text-right" />
              {/* Total Recovery Plan — moved to sit beside Recovery % (purple Results). */}
              <Th labelKey="recovery.monthTotal" className="text-right" />
              <Th labelKey="recovery.srCr" className="text-right text-muted-foreground" />
              <Th labelKey="recovery.liveRecovery" className="text-right text-muted-foreground" />
              {/* Actual Total Recovery (Actual Running Recovery) — the column the month is judged on: highlighted so it stands apart. */}
              <Th labelKey="recovery.actualRunningRecovery" className={cn("text-right", ACTUAL_TOTAL_HEAD)} />
              <Th labelKey="recovery.actionColumn" className="text-center" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleDealers.map((d) => {
              const v = valFor(d.dealerId);
              const cnStatus = cnStatusPresentation(d.cnRequestStatus);
              const monthTotal = v.plan + v.running;
              const recPct = d.running > 0 ? v.running / d.running : 0;
              const completed = recoveryDealerCompleted(v.plan, v.running, d.weeks);
              const noPlan = d.noPlan && !completed;
              const status = completed ? DealerPlanningStatus.COMPLETED : noPlan ? DealerPlanningStatus.NO_PLAN : DealerPlanningStatus.REMAINING;
              // Row-level Due↔Running lock: Running is editable only once Due ≥ Overdue+Due; Due locks once
              // Running has a value. Skipped in admin-edit mode so a Super Admin can freely correct.
              const rowLock = rowLockState(v.plan, v.running, d.overdue + d.due, adminMode, detail.dueValidation);
              return (
                <TableRow data-dealer-id={d.dealerId} key={d.dealerId} className={cn(noPlan && "opacity-60", d.changed && "bg-amber-100/40 dark:bg-amber-900/15")}>
                  <TableCell className="font-medium" style={{ color: status === DealerPlanningStatus.COMPLETED ? "hsl(var(--success))" : status === DealerPlanningStatus.NO_PLAN ? "hsl(var(--noplan))" : undefined }}>
                    {status === DealerPlanningStatus.COMPLETED ? "✓ " : status === DealerPlanningStatus.NO_PLAN ? "⦸ " : ""}<DealerName id={d.dealerId} name={d.dealerName} />
                    {noPlan && <NoPlanInfo reason={d.noPlanReason} detail={d.noPlanReasonDetail} />}
                    {d.missingInLatestAging && <span className="ml-1.5 rounded bg-warning/15 px-1.5 py-0.5 text-[10px] font-medium text-warning" title="This dealer is not in the latest Aging Report; the figures shown are the last known values.">Missing in latest aging</span>}
                  </TableCell>
                  {/* Section 1 — Dealer & Closing Balance. Current Outstanding KEEPS its amount change
                      delta; Outstanding Till Date is the month's opening balance (frozen after first import). */}
                  <TableCell className="text-right"><AgingCell credit value={d.outstanding} prev={d.prevAging?.outstanding} /></TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{money(d.outstandingTillDate)}</TableCell>
                  {/* Last Payment — latest Day Book Receipt: date on top, that same Receipt's Credit Amount
                      below in the existing small green delta style. "—" when the dealer has no Receipt. */}
                  <LastPaymentCell date={d.lastPaymentDate} amount={d.lastPaymentAmount} outstanding={d.outstanding} unavailableReason={d.lastPaymentUnavailableReason} history={{ dealerName: d.dealerName, payments: d.recentPayments ?? [], throughDate: d.paymentHistoryThroughDate ?? null }} />
                  {/* Section 2 — Recovery Planning. Delta indicators removed (kept only on Current Outstanding
                      and Actual Running Recovery). */}
                  <TableCell className="text-right tabular-nums">{money(d.overdue)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(d.due)}</TableCell>
                  {/* Due + Overdue — display-only combined pending amount. */}
                  <TableCell className="text-right tabular-nums font-medium">{money(d.due + d.overdue)}</TableCell>
                  <TableCell className="p-1 text-center">
                    <Input type="number" min={0} className="h-8 w-24 text-right" value={v.plan === 0 ? "" : v.plan} placeholder="0" disabled={d.inactive || (!editable && !adminMode) || noPlan || rowLock.dueLocked} title={rowLock.dueLocked ? "Locked — clear Running Recovery Plan first" : undefined} onChange={(e) => set(d.dealerId, "plan", e.target.value)} />
                  </TableCell>
                  {/* Section 3 — Recovery Progress. */}
                  <TableCell className="text-right tabular-nums">{money(d.running)}</TableCell>
                  <TableCell className="p-1 text-center">
                    <Input type="number" min={0} className="h-8 w-24 text-right" value={v.running === 0 ? "" : v.running} placeholder="0" disabled={d.inactive || (!editable && !adminMode) || noPlan || rowLock.runningDisabled} title={rowLock.runningDisabled ? "Enter a Due Recovery Plan ≥ Overdue + Due to enable" : undefined} onChange={(e) => set(d.dealerId, "running", e.target.value)} />
                    {rowLock.showWarning && <div className="mt-0.5 text-[10px] leading-tight text-destructive">Due Recovery Plan must be equal to or greater than Overdue + Due amount.</div>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{pct(recPct)}</TableCell>
                  {/* Total Recovery Plan (purple Results) — moved to sit beside Recovery %. */}
                  <TableCell className="text-right tabular-nums font-medium">{money(monthTotal)}</TableCell>
                  {/* Daybook-derived business values. Actual Running Recovery is DERIVED (Part 5):
                      Live Recovery + SR/CR − (Due + Overdue), never below zero; the badge shows ARR as
                      a percentage of the Running Recovery Plan (green if positive, red if negative). */}
                  <TableCell className="text-right tabular-nums text-muted-foreground">{money(d.srCr)}</TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground">{money(d.liveRecovery)}</TableCell>
                  <TableCell data-actual-total-recovery className={cn("text-right", ACTUAL_TOTAL_CELL)}>
                    <div className="text-right tabular-nums">
                      <div className="font-semibold">{money(d.actualRunningRecovery)}</div>
                      <PctDelta value={d.actualRunningRecovery} base={d.monthRunningRecovery} />
                    </div>
                  </TableCell>
                  {/* Action — Request CN and No Plan side by side, on every plan status. Disabled controls sit in a
                      span carrying the tooltip, because a disabled button receives no hover. */}
                  <TableCell className="text-center">
                    <div className="flex min-w-36 flex-col items-center">
                      <div className="flex items-center justify-center gap-1">
                        <span title={!canRequestCn ? "CN Requests can be raised by a Sales Officer or Regional Manager" : undefined}>
                          <Button
                            size="sm"
                            variant="outline"
                            disabled={d.inactive || !canRequestCn}
                            onClick={() => setCnRequestDealer(d)}
                          >
                            {cnLabels.request}
                          </Button>
                        </span>
                        {d.inactive ? null : editable ? (
                          noPlan ? (
                            <Button size="sm" variant="ghost" onClick={() => noPlanMut.mutate({ dealerId: d.dealerId, noPlan: false })} disabled={noPlanMut.isPending}>Undo</Button>
                          ) : (
                            <Button size="sm" variant="ghost" className="text-noplan" aria-label="Mark No Plan" title={cnLabels.noPlan} disabled={completed || savePending > 0 || saving || noPlanMut.isPending} onClick={() => { noPlanMut.reset(); setNoPlanFor(d); }}><Ban className="h-4 w-4" /></Button>
                          )
                        ) : noPlan ? (
                          <span
                            data-no-plan-badge
                            title={d.noPlanReason ? `Reason: ${d.noPlanReason}${d.noPlanReason === "Other" && d.noPlanReasonDetail ? ` — ${d.noPlanReasonDetail}` : ""}` : undefined}
                            className="whitespace-nowrap rounded-full border border-noplan/40 px-2 py-0.5 text-[11px] font-medium text-noplan"
                          >
                            {cnLabels.noPlan}
                          </span>
                        ) : (
                          <span title="No Plan can be marked only while the plan is Draft or Returned">
                            <Button size="sm" variant="ghost" className="text-noplan" aria-label="Mark No Plan" disabled><Ban className="h-4 w-4" /></Button>
                          </span>
                        )}
                      </div>
                      {cnStatus && (
                        <span className={cn("mt-1 text-[10px] font-medium leading-tight", cnStatus.color)}>
                          {cnLabels.lastCn} - {cnStatus.label}
                        </span>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <tfoot className="sticky bottom-0 z-[1] bg-muted/40 shadow-[0_-1px_0_hsl(var(--border))]">
            <TableRow className="bg-muted/40 font-semibold hover:bg-muted/40">
              <TableCell>Total</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.outstanding)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.outstandingTillDate)}</TableCell>
              {/* Last Payment has no meaningful column total (it's a per-dealer latest Receipt). */}
              <TableCell />
              <TableCell className="text-right tabular-nums">{money(totals.overdue)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.due)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.due + totals.overdue)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.recoveryPlan)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.runningOs)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.runningRecoveryPlan)}</TableCell>
              <TableCell className="text-right tabular-nums">{pct(totals.recoveryPct)}</TableCell>
              {/* Total Recovery Plan — moved beside Recovery %. */}
              <TableCell className="text-right tabular-nums">{money(totals.monthTotal)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.srCr)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.liveRecovery)}</TableCell>
              <TableCell className={cn("text-right tabular-nums font-bold", ACTUAL_TOTAL_HEAD)}>{money(totals.actualRunningRecovery)}</TableCell>
              <TableCell />
            </TableRow>
          </tfoot>
        </Table>
      </div>
      {noPlanFor && (
        <NoPlanDialog
          open={!!noPlanFor}
          dealerName={noPlanFor.dealerName}
          onOpenChange={(o) => !o && setNoPlanFor(null)}
          saving={noPlanMut.isPending}
          error={noPlanMut.error?.message}
          reasons={RECOVERY_NO_PLAN_REASONS}
          captureDetail
          onConfirm={(reason, detail) => { void flush().then(() => noPlanMut.mutate({ dealerId: noPlanFor.dealerId, noPlan: true, reason, reasonDetail: detail })).catch(() => undefined); /* a failed save keeps the edits and shows "Not saved"; No Plan waits */ }}
        />
      )}
      {cnRequestDealer && (
        <CreateRequestDialog
          role={role}
          initialDealerId={cnRequestDealer.dealerId}
          initialOfficerId={role === Role.REGIONAL_MANAGER && detail.officerId !== userId ? detail.officerId : undefined}
          onClose={() => setCnRequestDealer(null)}
          onCreated={() => {
            setCnRequestDealer(null);
            void qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] });
            void qc.invalidateQueries({ queryKey: ["cn-requests"] });
          }}
        />
      )}
    </div>
  );
}

/* -------------------------------- Week View ------------------------------- */

function WeekView({ detail, visibleDealers, isAdmin, canSubmit = false, onAdminEditAvailable, weekTarget = null }: { detail: RecoveryDetail; visibleDealers: RecoveryDealer[]; isAdmin: boolean; canSubmit?: boolean; onAdminEditAvailable: RegisterAdminEdit; weekTarget?: HTMLElement | null }) {
  const qc = useQueryClient();
  const editable = detail.weekEditable;
  // Open on the current (first editable) business week.
  const [weekNo, setWeekNo] = useViewState("recovery-workspace.weekNo", Math.min(Math.max(detail.currentWeek, 1), detail.weekCount));
  const lockByWeek = useMemo(() => new Map(detail.weekLocks.map((w) => [w.weekNo, w])), [detail.weekLocks]);
  const submittedByWeek = new Map((detail.weekSubmissions ?? []).map((w) => [w.weekNo, w]));

  // Admin-only: toggle a week's manual lock override (persisted globally on the plan).
  const toggleMut = useMutation({
    mutationFn: (wk: number) => api.post(`/api/recovery/plans/${detail.id}/week-lock`, { weekNo: wk }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] }),
  });

  const selectedLock = lockByWeek.get(weekNo);
  const selectedLocked = selectedLock?.locked ?? false;

  // Week selector: portaled into the filter row (beside Month / Dealer Tag) so it never scrolls sideways.
  const weekBar = (
    <div className="flex flex-col gap-1 text-sm">
      <span>Week</span>
      <div className="flex flex-wrap items-center gap-1.5">
        {Array.from({ length: detail.weekCount }, (_, i) => i + 1).map((wk) => {
          const lock = lockByWeek.get(wk);
          const locked = lock?.locked ?? false;
          const selected = wk === weekNo;
          // Tooltip differs by role + state (admin can act; users only see why).
          const tip = isAdmin
            ? "Click to unlock/lock this week"
            : locked
              ? (lock?.overridden ? "Locked by Admin override" : lock?.notStarted ? "Locked until the planning window opens" : "Locked because this week has ended")
              : (lock?.overridden ? "Unlocked by Admin override" : "Editable — the planning window is open");
          return (
            <span
              key={wk}
              className={cn(
                "inline-flex items-center gap-1 rounded-md border px-2 py-1 text-sm",
                selected ? "border-primary bg-accent" : "border-input hover:bg-muted/60",
              )}
            >
              <button type="button" className="flex flex-col items-start leading-tight" onClick={() => setWeekNo(wk)}>
                <span className="font-medium">Week {wk}</span>
                {lock && <span className="text-[11px] font-normal text-muted-foreground" data-week-range>{weekRangeLabel(lock)}</span>}
              </button>
              {submittedByWeek.has(wk) && (
                <span data-week-tick title={`Week ${wk} plan submitted`} aria-label={`Week ${wk} plan submitted`} className="text-success">
                  <CheckCircle2 className="h-3.5 w-3.5" />
                </span>
              )}
              {isAdmin ? (
                <button
                  type="button"
                  title={tip}
                  aria-label={tip}
                  disabled={toggleMut.isPending}
                  onClick={() => toggleMut.mutate(wk)}
                  className={cn("cursor-pointer", locked ? "text-warning" : "text-success")}
                >
                  {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                </button>
              ) : (
                <span title={tip} aria-label={tip} className={cn("cursor-default", locked ? "text-warning" : "text-success")}>
                  {locked ? <Lock className="h-3.5 w-3.5" /> : <Unlock className="h-3.5 w-3.5" />}
                </span>
              )}
            </span>
          );
        })}
      </div>
    </div>
  );

  return (
    // Normal flow inside the workspace's single scroll region (see MonthView): the week selector + grid
    // scroll with the page; the table's own sticky header/first column pin to that scroller.
    <div className="space-y-2">
      {weekTarget ? createPortal(weekBar, weekTarget) : weekBar}
      {!editable ? (
        <p className="sticky left-0 text-xs text-muted-foreground">Week View is locked in this state.</p>
      ) : selectedLocked ? (
        <p className="sticky left-0 text-xs text-warning">
          Week {weekNo} is locked{selectedLock?.overridden ? " by an Admin override" : selectedLock?.notStarted ? " until its planning window opens" : " — this week has ended"} — read-only. Values are preserved.
          {isAdmin ? " Click its lock icon to unlock." : ""}
        </p>
      ) : (
        selectedLock?.overridden && <p className="sticky left-0 text-xs text-success">Week {weekNo} was manually unlocked by an Admin.</p>
      )}
      <AfterLeavingSave key={weekNo} saveKey={weekSaveKey(detail.id, weekNo)}>
        <WeekGrid visibleDealers={visibleDealers} detail={detail} weekNo={weekNo} editable={editable} canSubmit={canSubmit} onSaved={() => qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] })} onAdminEditAvailable={onAdminEditAvailable} />
      </AfterLeavingSave>
    </div>
  );
}

/** One dealer's editable Week View values: the plan box (older plans may still carry a Running part) and the week's No Plan tick. */
type WeekEdit = { plan: number; running: number; noPlan?: boolean };

function WeekGrid({ detail, visibleDealers, weekNo, editable, canSubmit, onSaved, onAdminEditAvailable }: { detail: RecoveryDetail; visibleDealers: RecoveryDealer[]; weekNo: number; editable: boolean; canSubmit: boolean; onSaved: () => void; onAdminEditAvailable: RegisterAdminEdit }) {
  const initial = useMemo(() => weekValues(detail, weekNo), [detail, weekNo]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const seed = useMemo(() => initial, [detail.id, weekNo]);

  const qc = useQueryClient();
  // Week locking (server-computed in `weekLocks`): only the current week is editable by date; ended and future
  // weeks are read-only unless an admin unlocks them. Values stay filled; only editing is disabled.
  const weekLocked = detail.weekLocks.find((w) => w.weekNo === weekNo)?.locked ?? false;
  const canEditWeek = editable && !weekLocked;

  const persist = async (keys: string[], snap: Record<string, WeekEdit>) => {
    const entries = keys.map((dealerId) => ({ dealerId, weekRecoveryPlan: snap[dealerId]?.plan ?? 0, weekRunningRecovery: snap[dealerId]?.running ?? 0, noPlan: !!snap[dealerId]?.noPlan }));
    const res = await api.patch<{ dealers?: { dealerId: string; weekRecoveryPlan: number; weekRunningRecovery: number; noPlan?: boolean }[] }>(`/api/recovery/plans/${detail.id}/week`, { weekNo, entries });
    // Stored week values → cached plan; no full re-read (older server without `dealers` → the previous refresh).
    if (res?.dealers) await writeSavedPlan<RecoveryDetail>(qc, ["recovery-plan", detail.id], (cached) => applySavedWeek(cached, weekNo, res.dealers!));
    else onSaved();
  };
  const { values, saving, failed: saveFailed, error: saveError, pending: savePending, update, flush, adopt } = useAutosaveMap<WeekEdit>(seed, persist, {
    saveKey: weekSaveKey(detail.id, weekNo),
    title: `Recovery Plan · ${detail.officerName} · ${detail.monthName} · Week ${weekNo}`,
    describe: (dealerId, v) => {
      const shown = (w: WeekEdit | undefined) => (w?.noPlan ? "No Plan" : String((w?.plan ?? 0) + (w?.running ?? 0)));
      return `${dealerNameOf(detail, dealerId)}: ${shown(initial[dealerId])} → ${shown(v)}`;
    },
    canEdit: () => canEditWeek,
    reread: () => rereadPlan(qc, ["recovery-plan", detail.id]),
  });
  // Admin Edit Mode overlay (staged, separate from the officer autosave path).
  const canAdminEdit = !!detail.canAdminEdit;
  const [adminMode, setAdminMode] = useState(false);
  const [adminEdits, setAdminEdits] = useState<Record<string, WeekEdit>>({});
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const valFor = (dealerId: string): WeekEdit => (adminMode ? adminEdits[dealerId] ?? initial[dealerId] ?? { plan: 0, running: 0 } : values[dealerId] ?? { plan: 0, running: 0 });
  // One plan box: the typed amount is stored as the week's plan, and the older Running part is cleared. A plan amount clears the week's No Plan tick.
  const setWeekPlan = (dealerId: string, raw: string) => {
    const plan = Math.max(0, Number(raw) || 0);
    const next = { plan, running: 0, noPlan: plan > 0 ? false : !!valFor(dealerId).noPlan };
    if (adminMode) { setAdminEdits((prev) => ({ ...prev, [dealerId]: next })); return; }
    update(dealerId, next);
  };
  // The week's No Plan tick (last column): ticking clears this week's plan amount.
  const setWeekNoPlan = (dealerId: string, noPlan: boolean) => {
    const cur = valFor(dealerId);
    update(dealerId, noPlan ? { plan: 0, running: 0, noPlan: true } : { ...cur, noPlan: false });
  };
  const enterAdminMode = () => { setAdminEdits(initial); setAdminError(null); setAdminMode(true); };
  useHeaderEditPlan(canAdminEdit && !adminMode, enterAdminMode, onAdminEditAvailable);
  const cancelAdminMode = () => { setAdminMode(false); setAdminEdits({}); setAdminError(null); };
  const adminChanges = () => {
    const out: { dealerName: string; fieldName: string; oldValue: number; newValue: number }[] = [];
    for (const d of detail.dealers) {
      const base = initial[d.dealerId] ?? { plan: 0, running: 0 };
      const cur = adminEdits[d.dealerId] ?? base;
      if (base.plan + base.running !== cur.plan + cur.running) out.push({ dealerName: d.dealerName, fieldName: `Week ${weekNo} Rec. Plan`, oldValue: base.plan + base.running, newValue: cur.plan + cur.running });
    }
    return out;
  };
  const adminSave = async (reason: string) => {
    const entries: { dealerId: string; weekRecoveryPlan: number; weekRunningRecovery: number }[] = [];
    const changed: Record<string, WeekEdit> = {};
    for (const d of detail.dealers) {
      const base = initial[d.dealerId] ?? { plan: 0, running: 0 };
      const cur = adminEdits[d.dealerId] ?? base;
      if (base.plan + base.running === cur.plan + cur.running) continue;
      changed[d.dealerId] = cur;
      entries.push({ dealerId: d.dealerId, weekRecoveryPlan: cur.plan + cur.running, weekRunningRecovery: 0 });
    }
    setAdminSaving(true); setAdminError(null);
    try {
      await api.post(`/api/recovery/plans/${detail.id}/admin-edit`, { view: "week", weekNo, entries, reason });
      adopt(changed); // as in the month grid
      const fresh = await rereadPlan<RecoveryDetail>(qc, ["recovery-plan", detail.id]);
      if (fresh) adopt(weekValues(fresh, weekNo));
      setAdminMode(false); setAdminEdits({}); setReviewOpen(false);
    } catch (e) { setAdminError((e as Error).message); }
    finally { setAdminSaving(false); }
  };
  // ONE plan box per dealer: This Week Rec. Plan = the stored Due + Running for the week (older plans kept both).
  const weekPlanOf = (dealerId: string) => { const v = valFor(dealerId); return v.plan + v.running; };

  // Footer follows the same live values as the inputs (a view calculation only; never part of a save request).
  const totals = useMemo(
    () => weekViewTotals(visibleDealers, weekNo, (d) => weekPlanOf(d.dealerId)),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [visibleDealers, values, weekNo, adminMode, adminEdits],
  );

  // Week Submit (a tick on the week; no approval). Every active dealer needs THIS week's plan amount or the week's No Plan tick (or a month No Plan still in force).
  const submission = detail.weekSubmissions?.find((w) => w.weekNo === weekNo) ?? null;
  const rowState = (d: RecoveryDealer) => {
    const v = valFor(d.dealerId);
    const week = { weekRecoveryPlan: v.plan, weekRunningRecovery: v.running, weekNoPlan: !!v.noPlan };
    const monthNoPlan = d.noPlan && !recoveryDealerCompleted(d.monthRecoveryPlan, d.monthRunningRecovery, { ...d.weeks, [weekNo]: week });
    return { v, monthNoPlan, covered: weekPlanCovered(monthNoPlan, week) };
  };
  const remainingToSubmit = detail.dealers.filter((d) => !d.inactive && !rowState(d).covered).length;
  const submitMut = useMutation({
    mutationFn: async () => { await flush(); return api.post(`/api/recovery/plans/${detail.id}/week-submit`, { weekNo }); },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["recovery-plan", detail.id] }),
  });
  const submitBlocked = !canEditWeek ? `Week ${weekNo} is locked` : remainingToSubmit > 0 ? `Enter a Week ${weekNo} plan or tick No Plan for every dealer first (${remainingToSubmit} remaining)` : null;

  // Column sections, as in the business sketch: Dealer Data · Month Recovery Status · Week Recovery Performance.
  const weekSections: LabelSection[] = [
    { labelKey: "recovery.section.dealerData", span: 2, tone: "blue" },
    { labelKey: "recovery.section.monthRecoveryStatus", span: 3, tone: "amber" },
    { labelKey: "recovery.section.weekRecoveryPerformance", span: 5, tone: "purple" },
  ];
  const percentText = (value: number | null) => (value == null ? "–" : `${Math.round(value)}%`);
  return (
    <div className="space-y-2">
      {adminMode && <AdminEditBar onDone={() => setReviewOpen(true)} onCancel={cancelAdminMode} disabled={adminSaving} />}
      <ChangeReviewDialog
        open={reviewOpen}
        title={`Recovery Plan · ${detail.officerName} · Week ${weekNo}`}
        subtitle={`${detail.seasonName} · ${detail.monthName}`}
        changes={adminMode ? adminChanges() : []}
        saving={adminSaving}
        error={adminError}
        onConfirm={(reason) => { void adminSave(reason); }}
        onClose={() => setReviewOpen(false)}
      />
      {editable && (
        <div className="sticky left-0 flex flex-wrap items-center justify-end gap-3 text-sm text-muted-foreground">
          <AutosaveStatus saving={saving} failed={saveFailed} error={saveError} pending={savePending} />
          <Button size="sm" variant="outline" onClick={() => void flush().catch(() => undefined)} disabled={saving}><Save className="h-4 w-4" /> Save</Button>
          {canSubmit && (submission ? (
            <span data-week-submitted className="inline-flex items-center gap-1 text-success" title={`Submitted ${formatDate(submission.submittedAt)}${submission.submittedBy ? ` by ${submission.submittedBy}` : ""}`}>
              <CheckCircle2 className="h-4 w-4" /> Week {weekNo} submitted
            </span>
          ) : (
            <span title={submitBlocked ?? undefined}>
              <Button size="sm" disabled={!!submitBlocked || submitMut.isPending || saving} onClick={() => submitMut.mutate()}>
                <Send className="h-4 w-4" /> Submit Week {weekNo}
              </Button>
            </span>
          ))}
        </div>
      )}
      {submitMut.error && <p role="alert" className="sticky left-0 text-right text-xs text-destructive">{(submitMut.error as Error).message}</p>}
      <div className="w-max min-w-full rounded-lg border bg-background">
        <Table stickyFirstColumn stickyHeader externalScroll>
          <SectionColgroup leading={1} sections={weekSections} />
          <TableHeader>
            <LabelSectionHeaderRow leading={1} sections={weekSections} />
            <TableRow>
              <Th labelKey="col.dealer" className="min-w-[160px]" />
              <Th labelKey="recovery.lastPayment" className="text-right text-muted-foreground" />
              <Th labelKey="recovery.thisWeeksDue" className="text-right" />
              <Th labelKey="recovery.monthRecPlan" className="text-right" />
              <Th labelKey="recovery.monthActualRec" className="text-right" />
              <Th labelKey="recovery.monthPendency" className="text-right" />
              <Th labelKey="recovery.thisWeekRecPlan" className="text-center" />
              <Th labelKey="recovery.weekActualRec" className="text-right" />
              <Th labelKey="recovery.weekSrCn" className="text-right" />
              <Th labelKey="recovery.weekRecPercent" className="text-right" />
              <Th labelKey="recovery.weekNoPlan" className="text-center" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visibleDealers.map((d) => {
              const { v, monthNoPlan: noPlan, covered } = rowState(d);
              const f = weekViewFigures(d, weekNo, v.plan + v.running);
              const missing = !covered && !d.inactive && canEditWeek && !adminMode;
              return (
                <TableRow data-dealer-id={d.dealerId} key={d.dealerId} className={cn(noPlan && "opacity-60", d.changed && "bg-amber-100/40 dark:bg-amber-900/15")}>
                  <TableCell className="font-medium"><DealerName id={d.dealerId} name={d.dealerName} />{noPlan && <NoPlanInfo reason={d.noPlanReason} detail={d.noPlanReasonDetail} />}</TableCell>
                  {/* Dealer Data */}
                  <LastPaymentCell date={d.lastPaymentDate} amount={d.lastPaymentAmount} outstanding={d.outstanding} unavailableReason={d.lastPaymentUnavailableReason} history={{ dealerName: d.dealerName, payments: d.recentPayments ?? [], throughDate: d.paymentHistoryThroughDate ?? null }} />
                  <TableCell className="text-right tabular-nums">{money(d.dueByWeek?.[weekNo] ?? 0)}</TableCell>
                  {/* Month Recovery Status */}
                  <TableCell className="text-right tabular-nums">{money(f.monthPlan)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(f.monthActual)}</TableCell>
                  <TableCell className={cn("text-right tabular-nums", f.monthPendency > 0 && "text-warning")}>{money(f.monthPendency)}</TableCell>
                  {/* Week Recovery Performance — the one editable plan box */}
                  <TableCell className="p-1 text-center">
                    <Input type="number" min={0} aria-label="This Week Rec. Plan" aria-invalid={missing || undefined} className={cn("h-8 w-28 text-right", missing && "border-warning")} value={f.weekPlan === 0 ? "" : f.weekPlan} placeholder="0" disabled={d.inactive || (!canEditWeek && !adminMode) || noPlan || (!!v.noPlan && !adminMode)} onChange={(e) => setWeekPlan(d.dealerId, e.target.value)} />
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-success">{money(f.weekActual)}</TableCell>
                  <TableCell className="text-right tabular-nums">{money(f.weekSrCn)}</TableCell>
                  <TableCell className="text-right tabular-nums font-medium">{percentText(f.weekPercent)}</TableCell>
                  {/* Week No Plan (last column): Week Submit needs a plan amount or this tick for every active dealer */}
                  <TableCell className={cn("text-center", missing && "bg-warning/10")} data-week-no-plan={d.dealerId} data-week-missing={missing || undefined}>
                    <input type="checkbox" className="h-4 w-4 accent-primary align-middle" aria-label={`No Plan for ${d.dealerName} in Week ${weekNo}`}
                      title={noPlan ? "No Plan for the whole month (Month View)" : undefined}
                      checked={noPlan || !!v.noPlan} disabled={d.inactive || !canEditWeek || adminMode || noPlan} onChange={(e) => setWeekNoPlan(d.dealerId, e.target.checked)} />
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
          <tfoot className="sticky bottom-0 z-[1] bg-muted/40 shadow-[0_-1px_0_hsl(var(--border))]">
            <TableRow className="bg-muted/40 font-semibold hover:bg-muted/40">
              <TableCell>Total</TableCell>
              <TableCell />
              <TableCell className="text-right tabular-nums">{money(totals.due)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.monthPlan)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.monthActual)}</TableCell>
              <TableCell className={cn("text-right tabular-nums", totals.monthPendency > 0 && "text-warning")}>{money(totals.monthPendency)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.weekPlan)}</TableCell>
              <TableCell className="text-right tabular-nums text-success">{money(totals.weekActual)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(totals.weekSrCn)}</TableCell>
              <TableCell className="text-right tabular-nums">{percentText(totals.weekPercent)}</TableCell>
              <TableCell className="text-center text-xs font-normal text-muted-foreground">{remainingToSubmit > 0 ? `${remainingToSubmit} remaining` : "All filled"}</TableCell>
            </TableRow>
          </tfoot>
        </Table>
      </div>
    </div>
  );
}
