"use client";

import { useViewState } from "@/features/navigation/history";
import { BillingTaskRescheduleDialog } from "./billing-task-ui";
import type { DealerVisitResult } from "./dealer-visit-report";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import type { BillingTaskDto } from "./billing-task.server";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { DealerTableBody as TableBody } from "@/features/dealers/dealer-table-ui";
import { DealerName, useDealerMarkers } from "@/features/dealers/dealer-name-ui";
import { taggedDealersFirst } from "@/lib/dealer-tags";
import { createContext, useContext, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { CalendarClock, Eye, FileText, MoreVertical, Plus, Trash2, Save, Send, Check, CheckCheck, Ban } from "lucide-react";
import { api } from "@/lib/api-client";
import { formatDateTimeDMY } from "@/lib/date-format";
import { formatSchemeCurrency as formatCurrency } from "@/lib/utils";
import { cn } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { NativeSelect } from "@/components/ui/select";
import { OutstandingReportPanel, type OutstandingReportView } from "./late-report";
import { useLateApprovalSync } from "./use-late-approval-sync";
import { SearchableDropdown } from "@/components/ui/searchable-dropdown";
import { StatusDialog } from "@/features/party-planning/monthly-planning-page";
import type { MonthlyPlanDto } from "@/features/party-planning/monthly.server";
import { Skeleton } from "@/components/ui/skeleton";
import { PageHeader } from "@/components/layout/page-header";
import { Table, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLabel } from "@/features/labels/label-ui";
import { useDailyAutosave } from "./use-daily-autosave";
import { TaskOutcomeCell, outcomeUnitsPayload, rowActualOf, unitsFromDto, type UnitEdit } from "./task-outcome-cell";
import type { TaskUnitDto } from "./task-outcome.server";
import { Badge } from "@/components/ui/badge";
import { DailyWorkFieldset } from "./daily-work-fieldset";
import { MonthlyRecoveryPlanHeader, RecoveryPaymentModeField } from "./recovery-payment-mode";
import { AdminDailyWorkViewer } from "./admin-daily-work-viewer";
import { PlanningTasksSection } from "@/features/planning-tasks/planning-tasks-section";
import { CnRequestDetailDialog } from "@/features/cn-requests/cn-request-detail-dialog";
import { RowTaskInfo, TaskNotesStrip } from "./task-notes-ui";
import { isCnSundayDateKey } from "@/lib/cn-request";
import {
  combineDailyWorkRows, combineAppointmentRows, combineConversionRows, rowTaskType,
  currentBusinessDate, dailyWorkShowsResults, visibleDailyWorkRows, DEFAULT_DAILY_WORK_VIEW, DailyWorkView,
  type RecoveryPaymentMode, type RecoverySource, paymentModeApplies, paymentModeForActual, type DailyWorkDealerRow, type DailyWorkType, type AppointmentRow, type ConversionRow, type TaskType, type DailyWorkView as DailyWorkViewType,
  MANDATORY_SECTIONS, resolveDailyWorkSection, isValidTodaysPlan, invalidPlanRows, planRequiredMessage, type PlanRowToCheck, type MandatorySection,
  sectionSavedAsNoPlan,
} from "@/lib/daily-work";

/* --------------------------------- Types (mirror the service DTO) --------------------------------- */

interface SchemeOption { id: string; name: string }
interface DealerDto {
  entryId: string; batchId: string;
  dealerId: string; dealerName: string; monthlyPlan: number; actual: number; pending: number;
  todaysPlan: number | null; todaysActual: number | null; entryType: DailyWorkType; schemeId: string | null;
  autoContribution?: number; amountLocked?: boolean; rowKind?: "MANUAL" | "TASK"; // Recovery: Σ automatic amount in the row; true → the whole amount is automatic (read-only)
  recoverySource?: RecoverySource | null; // Recovery: the system source of an automatically generated row (locks its Recovery Type)
  followUpType?: "VISIT" | "TELEPHONIC" | null;
  paymentMode?: RecoveryPaymentMode | null;
  tasks?: TaskUnitDto[]; legacyOutcome?: boolean; // Daily Report: the identifiable tasks of the row with their outcomes (legacy rows: read-only Actual)
  status: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" | "NEW";
}
interface CnTask {
  taskId: string | null; entryId?: string | null; cnRequestId: string; dealerId: string; taskType: "CN_REQUEST"; planType: "RECOVERY";
  partyName: string; cnType: string; details: string | null; amount: number | null; reason: "PAYMENT_PENDING" | "OTHER" | null;
  kind: "CN_RECOVERY" | "CN_TASK"; recoveryAmount: number | null; taskDate: string | null;
  taskRescheduled: boolean; confirmed: boolean;
  acceptanceDate: string | null; expiryDate: string | null; paymentStatus: string | null;
}
interface Payload {
  section: "SALES" | "RECOVERY"; workDate: string; monthName: string | null; canEnterActual: boolean;
  availableDealers: AvailableDealer[]; manualDealerIds?: string[]; canPickDealerOwner?: boolean; applicableSchemes: SchemeOption[];
  applicableSchemesByDealer: Record<string, SchemeOption[]>; cnTasks?: CnTask[]; materializedCnTasks?: CnTask[]; dealers: DealerDto[];
  /** Daily Work entry ids that came from a Calendar Daily Task (Task Type "Calendar"). */
  calendarEntryIds?: string[];
  /** Billing Exception tasks inside today's editable Recovery rows, and every row carrying a Billing Exception contribution (Task Type label, all views). */
  billingTasks?: BillingTaskDto[]; billingEntryIds?: string[];
  /** Rows whose tasks were rescheduled earlier — the Rescheduled badge on the day they arrive. */
  rescheduledEntryIds?: string[];
  rescheduleCounts?: Record<string, number>;
}
interface AvailableDealer { id: string; name: string; monthlyPlan: number; actual: number; pending: number }

/** Local editable row (extends the server row with in-progress edits before save). */
interface EditRow {
  entryId: string; batchId: string;
  /** TASK = the row of ONE scheduled task (fixed, never merged); MANUAL = the dealer's one directly entered task (editable, removable). */
  rowKind: "MANUAL" | "TASK";
  dealerId: string; dealerName: string; monthlyPlan: number; actual: number; pending: number;
  todaysPlan: string; entryType: DailyWorkType; schemeId: string; todaysActual: string;
  recoverySource: RecoverySource | null;
  autoAmount: number; amountLocked: boolean;
  paymentMode: RecoveryPaymentMode | null;
  tasks: UnitEdit[]; legacyOutcome: boolean;
  /** A Regional Manager's newly added dealer that belongs to one of their Sales Officers: that officer (re-validated by the server; the task stays the RM's own). */
  ownerId?: string;
  /** Manual rows: how the dealer is followed up. "" = not chosen (an older draft entry, or a task row — nothing is invented for them). */
  followUpType: "VISIT" | "TELEPHONIC" | "";
  status: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" | "NEW";
}

const money = (n: number) => formatCurrency(n);
const numOr0 = (s: string) => { const n = Number(s); return Number.isFinite(n) ? n : 0; };

/** Shared Task Type cell text for individual Daily Plan rows. */
interface TaskTypeLabels { auto: string; manual: string; none: string; calendar: string }
const taskTypeText = (value: TaskType | null, L: TaskTypeLabels): string =>
  value === "AUTO" ? L.auto : value === "CALENDAR" ? L.calendar : value === "MANUAL" ? L.manual : L.none;

/**
 * The active section's Save Draft handle, lifted to the page so the button can live in the Plan Type toolbar
 * (next to No Plan + Submit) instead of at the bottom of each section. The section still OWNS the handler/state
 * (its own autosave.flush + saving/failed); this context only carries a reference — no duplicated logic.
 */
interface SaveDraftHandle { flush: () => Promise<void>; saving: boolean; failed: boolean; savedAt: number | null }
/** "SECTION:dealerId" keys the last Submit found without a Today's Plan > 0 — the matching input is outlined until its value becomes valid. */
const PlanErrorsContext = createContext<ReadonlySet<string>>(new Set());
const SaveDraftContext = createContext<{ register: (h: SaveDraftHandle | null) => void } | null>(null);

/** Called by the active section (PLAN, not finalized) to publish its Save Draft handle to the Plan Type toolbar. */
function useRegisterSaveDraft(active: boolean, handle: SaveDraftHandle): void {
  const ctx = useContext(SaveDraftContext);
  const { flush, saving, failed, savedAt } = handle;
  const registeredHandle = useMemo<SaveDraftHandle>(
    () => ({ flush, saving, failed, savedAt }),
    [flush, saving, failed, savedAt],
  );
  const register = ctx?.register;
  useEffect(() => {
    if (!register || !active) return;
    register(registeredHandle);
    // No cleanup-to-null on value change (would flicker the button); the next mounted section overwrites it.
  }, [register, active, registeredHandle]);
  // On unmount only (section / Plan↔Report switch) drop the handle so the toolbar never flushes a disposed controller.
  useEffect(() => () => register?.(null), [register]);
}

/* ---- Section completion status (progress bar + No Plan + submit gate) ---- */

type SectionStatusValue = "FILLED" | "NO_PLAN" | "REMAINING";
interface StatusPayload {
  workDate: string;
  sections: { section: MandatorySection; status: SectionStatusValue; hasData: boolean }[];
  counts: { filled: number; noPlan: number; remaining: number; total: number };
  canSubmit: boolean;
  hasSubmittedWork: boolean;
  canSubmitReport: boolean;
  isFinalized: boolean;
  selfRating: number | null;
  reportSections: { section: MandatorySection; required: boolean; complete: boolean; planStatus?: SectionStatusValue; reported?: boolean }[];
  autoTasksEnabled: boolean;
  previousReport?: { date: string; state: "NOT_APPLICABLE" | "SUBMITTED" | "PENDING" | "MISSED"; deadline: string };
  reportDeadline?: string;
  reportDeadlinePassed?: boolean;
  reportMissed?: boolean;
  reportApproved?: boolean;
  outstandingReport?: OutstandingReportView | null;
  /** Open Daily Work → Planning tasks due on or before this date (they block Submit Report). */
  planningTasksOpen?: number;
}
/** Shared status query — section saves / No Plan keep this key current so the bar and the ticks update immediately. */
const STATUS_KEY = (workDate: string) => ["daily-work-status", workDate] as const;

/** The report completion a Daily REPORT save returns (computed by the server on the saved state, same rules as the status read). */
interface ReportCompletionDto { hasBatches: boolean; complete: boolean; sections: StatusPayload["reportSections"] }
/**
 * After a Daily Report save: write the returned completion (single / double green ticks, required sections, Submit Report) into the cached status
 * instead of re-reading the whole status. Submit Report follows the server's own rule (open day + complete report + deadline not passed); the deadline
 * and finalization facts are unchanged by a draft save. An older server without `report` → the previous full refresh.
 */
export function applyReportCompletion(prev: StatusPayload, report: ReportCompletionDto): StatusPayload {
  return { ...prev, reportSections: report.sections, hasSubmittedWork: report.hasBatches, canSubmitReport: !prev.isFinalized && report.complete && !prev.reportDeadlinePassed && !(prev.planningTasksOpen ?? 0) };
}
function refreshAfterReportSave(qc: ReturnType<typeof useQueryClient>, workDate: string, res: { report?: ReportCompletionDto } | undefined) {
  if (res?.report) qc.setQueryData<StatusPayload>(STATUS_KEY(workDate), (prev) => (prev ? applyReportCompletion(prev, res.report!) : prev));
  else qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) });
}
/**
 * The shared "No Plan" wording (Edit Labels → daily_work.action.no_plan) plus which sections the day's SUBMITTED report batches saved as No Plan.
 * Only the explicit saved decision counts; an empty section never becomes No Plan by itself.
 */
function useReportNoPlan(workDate: string, view: DailyWorkViewType) {
  const label = useLabel("daily_work.action.no_plan");
  const { data } = useQuery<SummaryPayload>({
    queryKey: ["daily-work", "SUMMARY", workDate, view],
    queryFn: () => api.get<SummaryPayload>(`/api/daily-work?section=SUMMARY&view=${view}&date=${workDate}`),
    enabled: view === DailyWorkView.REPORT,
  });
  return { label, is: (section: string) => view === DailyWorkView.REPORT && sectionSavedAsNoPlan(data?.batches, section) };
}

function useDailyStatus(workDate: string) {
  return useQuery<StatusPayload>({ queryKey: STATUS_KEY(workDate), queryFn: () => api.get<StatusPayload>(`/api/daily-work/status?date=${workDate}`) });
}

/* ==================================== Page ==================================== */

type Section = "SALES" | "RECOVERY" | "APPOINTMENT" | "SCHEME_CONVERSION" | "VISITS" | "OTHERS";

export function DailyWorkPage({ role }: { role: Role }) {
  return isAdministrativeRole(role) ? <AdminDailyWorkViewer /> : <OwnerDailyWorkPage />;
}

function OwnerDailyWorkPage() {
  const qc = useQueryClient();
  const [view, setView] = useViewState<DailyWorkViewType>("daily-work-page.view", DEFAULT_DAILY_WORK_VIEW, "step");
  const [requestedSection, setRequestedSection] = useViewState<Section>("daily-work-page.requestedSection", "SALES");
  // Daily Work → Planning (Admin-sent planning tasks) is its own tab, outside the mandatory section machinery.
  const [planningTab, setPlanningTab] = useViewState("daily-work-page.planningTab", false);
  const setSection = (s: Section) => { setPlanningTab(false); setRequestedSection(s); };
  // A stale/disabled section (e.g. Scheme Conversion while switched off) falls back to Sales — never an unusable page, no loop.
  const section = resolveDailyWorkSection(requestedSection);
  const [workDate, setWorkDate] = useState(currentBusinessDate);
  // Keep a long-open page aligned with the India business day when midnight passes.
  useEffect(() => {
    const syncBusinessDate = () => setWorkDate(currentBusinessDate());
    const timer = window.setInterval(syncBusinessDate, 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const { data: todayStatus } = useDailyStatus(workDate);
  // The server is authoritative; this also closes the brief boundary window if a request crosses midnight.
  useEffect(() => {
    if (todayStatus?.workDate && todayStatus.workDate !== workDate) setWorkDate(todayStatus.workDate);
  }, [todayStatus?.workDate, workDate]);
  // The Daily Report view works on YESTERDAY's report while it is still submittable (before its 12:00 PM deadline) — it must be
  // submitted before today's plan. Once it is Missed (or submitted) the page is back on today. Plan view is always today.
  const previousPending = todayStatus?.previousReport?.state === "PENDING" ? todayStatus.previousReport.date : null;
  // A Sales Officer's OLDER unfinished report (new policy) stays the Report view's date — however many days ago it was — and blocks a new plan until it is submitted.
  const outstanding = todayStatus?.outstandingReport ?? null;
  useLateApprovalSync(outstanding);
  const activeDate = view === DailyWorkView.REPORT && (outstanding?.date ?? previousPending) ? (outstanding?.date ?? previousPending)! : workDate;
  const { data: dayStatus } = useDailyStatus(activeDate);
  // A report past its deadline (and without an approved late-submission request) is read-only; the server enforces it too.
  const sectionLocked = (dayStatus?.isFinalized ?? false) || (view === DailyWorkView.REPORT && (dayStatus?.reportDeadlinePassed ?? false));
  const previousMissed = todayStatus?.previousReport?.state === "MISSED" ? todayStatus.previousReport.date : null;
  const missedText = useLabel("daily_work.report.missed");
  const reportForText = useLabel("daily_work.report.for_date");
  const title = useLabel("daily_work.title");
  const planning = useLabel("daily_work.page.breadcrumb_planning");
  const subtitle = useLabel("daily_work.page.subtitle");
  const dailyPlan = useLabel("daily_work.view.plan");
  const dailyReport = useLabel("daily_work.view.report");
  const noSubmittedReport = useLabel("daily_work.report.no_submitted");
  const dailyReportLocked = useLabel("daily_work.report.locked");
  const selfRatingLabel = useLabel("daily_work.rating.self_rating");
  const planReportTitle = useLabel("daily_work.container.plan_report");
  const cnTasksTitle = useLabel("daily_work.container.cn_tasks");
  const dailyWorkPlanningTitle = useLabel("daily_work.container.planning");
  const dailyTaskTitle = useLabel("daily_work.container.daily_task");
  const planningTabLabel = useLabel("daily_work.section.planning");
  const labels: Record<Section, string> = {
    SALES: useLabel("daily_work.section.sales"),
    RECOVERY: useLabel("daily_work.section.recovery"),
    APPOINTMENT: useLabel("daily_work.section.appointment"),
    SCHEME_CONVERSION: useLabel("daily_work.section.scheme_conversion"),
    VISITS: useLabel("daily_work.section.visits"),
    OTHERS: useLabel("daily_work.section.others"),
  };
  // Authoritative per-section status (FILLED / NO_PLAN / REMAINING) reused for the minimal per-tab indicators.
  const sectionStatusMap = new Map<MandatorySection, SectionStatusValue>((dayStatus?.sections ?? []).map((x) => [x.section, x.status]));
  const reportStatusMap = new Map((dayStatus?.reportSections ?? []).map((x) => [x.section, x]));
  // The active section publishes its Save Draft handle here so the Plan Type toolbar can render the button.
  const [draftHandle, setDraftHandle] = useState<SaveDraftHandle | null>(null);
  const registerSaveDraft = useCallback((next: SaveDraftHandle | null) => {
    setDraftHandle((current) => {
      if (current === next) return current;
      if (current && next
        && current.flush === next.flush
        && current.saving === next.saving
        && current.failed === next.failed
        && current.savedAt === next.savedAt) return current;
      return next;
    });
  }, []);
  const saveDraftContextValue = useMemo(() => ({ register: registerSaveDraft }), [registerSaveDraft]);
  const [planErrors, setPlanErrors] = useState<ReadonlySet<string>>(new Set());
  return (
    <SaveDraftContext.Provider value={saveDraftContextValue}>
    <PlanErrorsContext.Provider value={planErrors}>
    <div className="space-y-5">
      <PageHeader
        crumbs={[{ label: planning }, { label: title }]}
        title={title}
        subtitle={subtitle}
      />
      <DailyWorkFieldset legend={planReportTitle}>
        <div className="inline-flex max-w-full flex-wrap rounded-md border bg-background p-0.5 text-sm">
          {([
            { value: DailyWorkView.PLAN, label: dailyPlan },
            { value: DailyWorkView.REPORT, label: dailyReport },
          ] as const).map((option) => (
            <button
              key={option.value}
              type="button"
              onClick={() => setView(option.value)}
              className={cn("rounded px-4 py-1.5 font-medium", view === option.value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
            >
              {option.label}
            </button>
          ))}
        </div>
      </DailyWorkFieldset>

      <DailyWorkFieldset legend={dailyWorkPlanningTitle}>
        {/* Left: section tabs (with status icons below each). Right: the actions for the selected view.
            On narrow widths the action group wraps to its own line instead of overlapping the tabs. */}
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="inline-flex flex-wrap rounded-md border bg-background p-0.5 text-sm">
            {MANDATORY_SECTIONS.map((s) => (
              // Each section is a column: the button holds ONLY the label; the status icon sits directly below it,
              // outside the button, so the active (blue) button never hides the icon. Reuses the existing status.
              <div key={s} className="flex flex-col items-center">
                <button
                  onClick={() => setSection(s)}
                  className={cn("rounded px-3 py-1.5 font-medium", !planningTab && section === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
                >
                  {labels[s]}
                </button>
                <SectionStatusIcon
                  status={view === DailyWorkView.REPORT ? reportStatusMap.get(s)?.planStatus : sectionStatusMap.get(s)}
                  report={view === DailyWorkView.REPORT}
                  reported={reportStatusMap.get(s)?.reported || dayStatus?.isFinalized}
                />
              </div>
            ))}
            <div className="flex flex-col items-center">
              <button
                type="button"
                data-planning-tab
                onClick={() => setPlanningTab(true)}
                className={cn("rounded px-3 py-1.5 font-medium", planningTab ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}
              >
                {planningTabLabel}
                {(dayStatus?.planningTasksOpen ?? 0) > 0 && (
                  <span className="ml-1.5 rounded-full bg-amber-500 px-1.5 text-xs font-semibold text-white" title="Open planning tasks">{dayStatus!.planningTasksOpen}</span>
                )}
              </button>
            </div>
          </div>
          {/* Plan and Report actions share this toolbar while retaining their existing handlers. */}
          {view === DailyWorkView.PLAN && !dayStatus?.isFinalized && !outstanding && (
            <DailyWorkActions workDate={workDate} section={section} draft={draftHandle} onPlanErrors={setPlanErrors} hideNoPlan={planningTab} />
          )}
          {view === DailyWorkView.REPORT && dayStatus?.hasSubmittedWork && (
            <DailyReportProgress workDate={activeDate} draft={draftHandle} />
          )}
        </div>
      </DailyWorkFieldset>

      {/* Today's Auto Tasks — a shared Daily Work block, separate from the selected planning section. This block's
          VISIBILITY alone is controlled by the "Enable Auto Tasks" Recovery Setting (default OFF). Auto Task
          scheduling, materialization, rescheduling, payment and the Daily Report are unaffected by this flag. */}
      {dayStatus?.autoTasksEnabled && (
        <DailyWorkFieldset legend={cnTasksTitle}>
          <CnTasksPanel onChanged={() => { qc.invalidateQueries({ queryKey: ["daily-work"] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); }} />
        </DailyWorkFieldset>
      )}

      <DailyWorkFieldset legend={dailyTaskTitle}>
        {/* Day actions live in the Plan Type fieldset; Daily Task starts directly with its content. */}
        {/* Yesterday's report that was never submitted before its deadline: informational only, it no longer blocks today's plan. */}
        {previousMissed && !outstanding && (
          <p role="status" className="rounded-lg border border-dashed px-4 py-2 text-sm text-muted-foreground">{previousMissed}: {missedText.replace("{deadline}", formatDateTimeDMY(todayStatus?.previousReport?.deadline))}</p>
        )}
        {view === DailyWorkView.REPORT && activeDate !== workDate && (
          <p role="status" className="rounded-lg border bg-muted/30 px-4 py-2 text-sm text-muted-foreground">{reportForText.replace("{date}", activeDate)}</p>
        )}
        {!planningTab && view === DailyWorkView.REPORT && dayStatus && !dayStatus.hasSubmittedWork && (
          <div className="rounded-lg border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">
            {noSubmittedReport}
          </div>
        )}
        {/* Final Self Rating is shown only after the Daily Report is finalized. */}
        {view === DailyWorkView.REPORT && dayStatus?.isFinalized && (
          <div className="flex items-center justify-between rounded-lg border bg-background px-4 py-2.5 text-sm">
            <span className="text-muted-foreground">{selfRatingLabel}</span>
            <span className="font-medium tabular-nums">{dayStatus.selfRating != null ? `${dayStatus.selfRating} / 10` : "—"}</span>
          </div>
        )}

        {outstanding && (
          <OutstandingReportPanel outstanding={outstanding} onOpenReport={view === DailyWorkView.PLAN ? () => setView(DailyWorkView.REPORT) : undefined} onChanged={() => qc.invalidateQueries({ queryKey: ["daily-work-status"] })} />
        )}
        {planningTab && <PlanningTasksSection workDate={activeDate} locked={dayStatus?.isFinalized ?? false} />}
        {/* Remount when the authoritative business date changes so today's editor re-seeds cleanly. */}
        <div className={cn(
          planningTab && "hidden",
          view === DailyWorkView.PLAN && outstanding && "hidden",
          view === DailyWorkView.REPORT && dayStatus && !dayStatus.hasSubmittedWork && "hidden",
          view === DailyWorkView.PLAN && dayStatus?.isFinalized && "hidden",
        )}>
          {section === "APPOINTMENT" ? (
            <AppointmentSection key={`appt-${activeDate}-${view}`} workDate={activeDate} view={view} locked={sectionLocked} />
          ) : section === "SCHEME_CONVERSION" ? (
            <ConversionSection key={`conv-${activeDate}-${view}`} workDate={activeDate} view={view} locked={sectionLocked} />
          ) : section === "VISITS" || section === "OTHERS" ? (
            // Visits + Others share one SUMMARY record per planning batch; the toggle focuses the visible fields.
            <div className="space-y-3">
              <TaskNotesStrip date={activeDate} section={section} />
              <SummarySection key={`summary-${activeDate}-${view}`} workDate={activeDate} focus={section} view={view} locked={sectionLocked} />
            </div>
          ) : (
            <DailyWorkSection key={`${section}-${activeDate}-${view}`} section={section} workDate={activeDate} view={view} locked={sectionLocked} />
          )}
        </div>
        {!planningTab && view === DailyWorkView.PLAN && dayStatus?.isFinalized && (
          <div className="rounded-lg border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">{dailyReportLocked}</div>
        )}
      </DailyWorkFieldset>
    </div>
    </PlanErrorsContext.Provider>
    </SaveDraftContext.Provider>
  );
}

/* ==================================== Section status + Submit ==================================== */

/**
 * Minimal per-section status shown directly under a section tab label. FILLED → green tick; NO_PLAN → the same
 * purple Ban symbol the Recovery No-Plan UI uses (lucide `Ban` + `text-noplan`); REMAINING/undefined → nothing.
 * Report tabs use submitted-plan facts: one tick until all report answers are saved, then two ticks.
 * Fixed height so tab labels stay aligned whether or not an icon is present.
 */
export function SectionStatusIcon({ status, report = false, reported = false }: { status?: SectionStatusValue; report?: boolean; reported?: boolean }) {
  const noPlanLabel = useLabel("daily_work.action.no_plan");
  const filledLabel = useLabel("daily_work.status.filled");
  const plannedLabel = useLabel("daily_work.status.report_planned");
  const reportedLabel = useLabel("daily_work.status.report_completed");
  return (
    <span className="flex h-3.5 items-center justify-center">
      {status === "FILLED" ? report && reported
        ? <CheckCheck className="h-3.5 w-4 text-success" aria-label={reportedLabel} />
        : <Check className="h-3.5 w-3.5 text-success" aria-label={report ? plannedLabel : filledLabel} />
        : status === "NO_PLAN" ? <Ban className="h-3.5 w-3.5 text-noplan" aria-label={noPlanLabel} />
          : null}
    </span>
  );
}

/**
 * Day-level actions rendered on the right of the Plan Type fieldset (no separate box): No Plan (active section) +
 * Save Draft (the active section's own flush, lifted via context) + Submit Daily Work. All three reuse the exact
 * existing handlers/state — No-Plan eligibility, autosave flush, and submission gating (`canSubmit`) are unchanged.
 */
function DailyWorkActions({ workDate, section, draft, onPlanErrors, hideNoPlan = false }: { workDate: string; section: Section; draft: SaveDraftHandle | null; onPlanErrors: (keys: ReadonlySet<string>) => void; hideNoPlan?: boolean }) {
  const qc = useQueryClient();
  const { data } = useDailyStatus(workDate);
  const [error, setError] = useState<string | null>(null);
  const L = {
    submit: useLabel("daily_work.action.submit_day"),
    submitting: useLabel("daily_work.state.submitting"),
    saveDraft: useLabel("daily_work.action.save_draft"),
    saving: useLabel("daily_work.state.saving"),
    planRequired: useLabel("daily_work.validation.plan_required"),
    sales: useLabel("daily_work.section.sales"),
    recovery: useLabel("daily_work.section.recovery"),
    previousRequired: useLabel("daily_work.validation.previous_report_required"),
  };
  const submitMut = useMutation({
    mutationFn: () => api.post("/api/daily-work/submit-day", { workDate }),
    onSuccess: () => { setError(null); qc.invalidateQueries({ queryKey: ["daily-work"] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); },
    onError: (e) => setError((e as Error).message),
  });
  // Submit pre-check (the server enforces the same rule): every Sales / Recovery dealer row must have a Today's Plan > 0. Save the
  // active section first, then read the saved rows of BOTH sections (only one section's rows live in this page's state at a time).
  const [checking, setChecking] = useState(false);
  const trySubmit = async () => {
    setError(null); setChecking(true);
    try {
      await draft?.flush();
      const [sales, recovery] = await Promise.all((["SALES", "RECOVERY"] as const).map((sec) =>
        api.get<{ dealers: { entryId: string; dealerId: string; dealerName: string; todaysPlan: number | null }[] }>(`/api/daily-work?section=${sec}&view=PLAN&date=${workDate}`)));
      const rows: PlanRowToCheck[] = [
        ...sales.dealers.map((d) => ({ section: "SALES" as const, key: d.entryId, dealerId: d.dealerId, dealerName: d.dealerName, todaysPlan: d.todaysPlan })),
        ...recovery.dealers.map((d) => ({ section: "RECOVERY" as const, key: d.entryId, dealerId: d.dealerId, dealerName: d.dealerName, todaysPlan: d.todaysPlan })),
      ];
      const bad = invalidPlanRows(rows);
      onPlanErrors(new Set(bad.map((row) => `${row.section}:${(row as { key?: string }).key ?? row.dealerId}`)));
      if (bad.length > 0) { setError(planRequiredMessage(L.planRequired, bad, { SALES: L.sales, RECOVERY: L.recovery })); return; }
      submitMut.mutate();
    } catch (e) { setError((e as Error).message); } finally { setChecking(false); }
  };
  if (!data || data.isFinalized) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {!hideNoPlan && <SectionNoPlanButton workDate={workDate} section={section} />}
        {/* Save Draft = the active section's own autosave flush (same handler/state), lifted here via context. */}
        <Button variant="outline" size="sm" disabled={!draft || draft.saving} onClick={() => { void draft?.flush(); }}>
          <Save className="h-4 w-4" /> {draft?.saving ? L.saving : L.saveDraft}
        </Button>
        <Button size="sm" disabled={!data.canSubmit || submitMut.isPending || checking} onClick={() => { void trySubmit(); }}>
          <Send className="h-4 w-4" /> {submitMut.isPending ? L.submitting : L.submit}
        </Button>
      </div>
      {/* Why Submit is unavailable: yesterday's report is outstanding (still open) or overdue. The server enforces it too. */}
      {data.previousReport?.state === "PENDING" && <p role="status" className="max-w-xs text-right text-xs text-muted-foreground">{L.previousRequired}</p>}
      {error && <p className="max-w-sm whitespace-pre-line text-right text-xs text-destructive">{error}</p>}
    </div>
  );
}

/** The existing single Daily Report submission action, rendered in the Plan Type toolbar. */
function DailyReportProgress({ workDate, draft }: { workDate: string; draft: SaveDraftHandle | null }) {
  const qc = useQueryClient();
  const { data } = useDailyStatus(workDate);
  const [ratingOpen, setRatingOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submit = useLabel("daily_work.action.submit_report");
  const deadlinePassed = useLabel("daily_work.validation.report_deadline_passed");
  const missed = useLabel("daily_work.report.missed");
  const L = { saveDraft: useLabel("daily_work.action.save_draft"), saving: useLabel("daily_work.state.saving"), saved: useLabel("daily_work.state.saved"), failed: useLabel("daily_work.state.save_failed") };
  const submitMut = useMutation({
    mutationFn: (selfRating: number) => api.post("/api/daily-work/submit-report", { workDate, selfRating }),
    onSuccess: () => { setError(null); setRatingOpen(false); qc.invalidateQueries({ queryKey: ["daily-work"] }); qc.invalidateQueries({ queryKey: ["daily-work-status"] }); }, // every status: today's plan gate depends on this report
    onError: (e) => setError((e as Error).message),
  });
  if (!data || data.isFinalized) return null;
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex flex-wrap items-center justify-end gap-2">
        {/* Report actuals autosave through the same engine as Daily Plan; this flushes any pending edit (it never submits). */}
        <Button variant="outline" size="sm" disabled={!draft || draft.saving} onClick={() => { void draft?.flush(); }}>
          <Save className="h-4 w-4" /> {draft?.saving ? L.saving : L.saveDraft}
        </Button>
        <Button size="sm" disabled={!data.canSubmitReport || submitMut.isPending} onClick={() => { setError(null); setRatingOpen(true); }}>
          <Send className="h-4 w-4" /> {submit}
        </Button>
      </div>
      {draft && (draft.failed || (!draft.saving && draft.savedAt)) && (
        <p role="status" className={cn("text-xs", draft.failed ? "text-destructive" : "text-muted-foreground")}>{draft.failed ? L.failed : L.saved}</p>
      )}
      {(data.planningTasksOpen ?? 0) > 0 && <p role="status" className="max-w-xs text-right text-xs text-amber-700">Planning: {data.planningTasksOpen} task{data.planningTasksOpen === 1 ? "" : "s"} need Completed, Reschedule or Abandon before you submit.</p>}
      {data.reportDeadlinePassed && <p role="alert" className="max-w-xs text-right text-xs text-destructive">{(data.reportMissed ? missed : deadlinePassed).replace("{deadline}", formatDateTimeDMY(data.reportDeadline))}</p>}
      {error && !ratingOpen && <p className="text-xs text-destructive">{error}</p>}
      {ratingOpen && <SelfRatingModal pending={submitMut.isPending} serverError={error} onCancel={() => { setError(null); setRatingOpen(false); }} onConfirm={(rating) => submitMut.mutate(rating)} />}
    </div>
  );
}

/**
 * Day-level Submit → Self Rating modal. The rating starts UNSET (no business default); the slider and numeric
 * input stay in sync; Confirm is disabled until a valid integer 1–10 is chosen. The server re-validates and
 * finalizes the submission + rating atomically, so this is a convenience gate, not the source of truth.
 */
function SelfRatingModal({ pending, serverError, onCancel, onConfirm }: {
  pending: boolean;
  serverError: string | null;
  onCancel: () => void;
  onConfirm: (rating: number) => void;
}) {
  const L = {
    title: useLabel("daily_work.rating.title"),
    prompt: useLabel("daily_work.rating.prompt"),
    field: useLabel("daily_work.rating.field"),
    placeholder: useLabel("daily_work.rating.placeholder"),
    cancel: useLabel("daily_work.action.cancel"),
    submit: useLabel("daily_work.action.submit_report"),
    submitting: useLabel("daily_work.state.submitting"),
    invalid: useLabel("daily_work.validation.rating_required"),
  };
  // Unset until the SO explicitly chooses. "" = nothing selected yet (never defaults to a business value).
  const [rating, setRating] = useState<number | "">("");
  const valid = typeof rating === "number" && Number.isInteger(rating) && rating >= 1 && rating <= 10;

  return (
    <Dialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>{L.title}</DialogTitle></DialogHeader>
        <div className="space-y-4">
          <p className="text-sm text-muted-foreground">{L.prompt}</p>
          <div className="text-center text-2xl font-semibold tabular-nums">
            {valid ? `${rating} / 10` : <span className="text-base font-normal text-muted-foreground">{L.placeholder}</span>}
          </div>
          {/* Slider (1–10). Until a value is chosen it sits at the low end but records no value. */}
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">1</span>
            <input
              type="range"
              min={1}
              max={10}
              step={1}
              value={typeof rating === "number" ? rating : 1}
              onChange={(e) => setRating(Number(e.target.value))}
              className="h-2 w-full cursor-pointer appearance-none rounded-full bg-muted accent-primary"
              aria-label={L.field}
            />
            <span className="text-xs text-muted-foreground">10</span>
          </div>
          <div className="space-y-1.5">
            <Label>{L.field}</Label>
            <Input
              type="number"
              min={1}
              max={10}
              step={1}
              inputMode="numeric"
              placeholder={L.placeholder}
              value={rating === "" ? "" : String(rating)}
              onChange={(e) => {
                const v = e.target.value;
                if (v === "") { setRating(""); return; }
                const n = Number(v);
                setRating(Number.isFinite(n) ? n : "");
              }}
              className="w-24"
            />
          </div>
          {serverError && <p className="text-sm text-destructive">{serverError}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onCancel} disabled={pending}>{L.cancel}</Button>
          <Button onClick={() => valid && onConfirm(rating as number)} disabled={!valid || pending}>
            <Send className="h-4 w-4" /> {pending ? L.submitting : L.submit}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The active section's No Plan / Undo No Plan button (disabled when the section has data). Logic unchanged. */
function SectionNoPlanButton({ workDate, section }: { workDate: string; section: Section }) {
  const qc = useQueryClient();
  const { data } = useDailyStatus(workDate);
  const L = {
    markNoPlan: useLabel("daily_work.action.no_plan"),
    undoNoPlan: useLabel("daily_work.action.undo_no_plan"),
  };
  const info = data?.sections.find((s) => s.section === section);
  const mut = useMutation({
    mutationFn: (noPlan: boolean) => api.post("/api/daily-work/no-plan", { workDate, section, noPlan }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); },
    onError: (e) => alert((e as Error).message),
  });
  if (!info) return null;
  return info.status === "NO_PLAN" ? (
    <Button size="sm" variant="outline" disabled={mut.isPending} onClick={() => mut.mutate(false)}>{L.undoNoPlan}</Button>
  ) : (
    // No Plan is disabled once the section has real data (invariant: No Plan + data never coexist).
    <Button size="sm" variant="outline" disabled={mut.isPending || info.hasData} onClick={() => mut.mutate(true)}>{L.markNoPlan}</Button>
  );
}

/* ==================================== One section table ==================================== */

function DailyWorkSection({ section, workDate, view, locked }: { section: "SALES" | "RECOVERY"; workDate: string; view: DailyWorkViewType; locked: boolean }) {
  const qc = useQueryClient();
  const isSales = section === "SALES";

  const { data, isLoading } = useQuery<Payload>({
    queryKey: ["daily-work", section, workDate, view],
    queryFn: () => api.get<Payload>(`/api/daily-work?section=${section}&view=${view}&date=${workDate}`),
  });

  const [rows, setRows] = useState<EditRow[]>([]);
  const planErrors = useContext(PlanErrorsContext);
  const [addOpen, setAddOpen] = useState(false);
  const [autoTaskEntryId, setAutoTaskEntryId] = useState<string | null>(null);
  const [billingReschedule, setBillingReschedule] = useState<BillingTaskDto | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hydratedRef = useRef(false);
  const seedHydrationPendingRef = useRef(false);
  const visitSigRef = useRef(""); // the Visit dealers of this section as last known to the server

  // Seed editable rows from the server payload (the current editable batch's draft).
  useEffect(() => {
    if (!data) return;
    visitSigRef.current = data.dealers.filter((d) => (d.rowKind ?? "MANUAL") === "MANUAL" && d.followUpType === "VISIT").map((d) => d.dealerId).sort().join(",");
    setRows(
      data.dealers.map((d) => ({
        entryId: d.entryId, batchId: d.batchId, rowKind: d.rowKind ?? "MANUAL",
        dealerId: d.dealerId, dealerName: d.dealerName, monthlyPlan: d.monthlyPlan, actual: d.actual, pending: d.pending,
        todaysPlan: d.todaysPlan == null ? "" : String(d.todaysPlan),
        entryType: d.entryType, schemeId: d.schemeId ?? "", recoverySource: d.recoverySource ?? null, autoAmount: d.autoContribution ?? 0, amountLocked: d.amountLocked ?? false, paymentMode: d.paymentMode ?? null,
        todaysActual: d.todaysActual == null ? "" : String(d.todaysActual),
        tasks: unitsFromDto(d.tasks ?? []), legacyOutcome: d.legacyOutcome ?? false,
        status: d.status, followUpType: d.followUpType ?? "",
      })),
    );
    hydratedRef.current = false; // mark for re-hydration of the autosave baseline
    seedHydrationPendingRef.current = true;
  }, [data]);

  const salesSchemes = data?.applicableSchemes ?? [];
  const recoverySchemesByDealer = data?.applicableSchemesByDealer ?? {};
  const canEnterActual = data?.canEnterActual ?? false;

  const L = {
    dealer: useLabel("col.dealer"),
    dealers: useLabel("daily_work.count.dealers"), task: useLabel("daily_work.count.task"), tasks: useLabel("daily_work.count.tasks"),
    plan: useLabel(isSales ? "daily_work.col.monthly_sales_plan" : "daily_work.col.monthly_recovery_plan"),
    pending: useLabel("col.pending"),
    todaysPlan: useLabel("daily_work.col.todays_plan"),
    type: useLabel(isSales ? "daily_work.col.sales_type" : "daily_work.col.recovery_type"),
    paymentMode: useLabel("daily_work.col.payment_mode"),
    actual: useLabel(isSales ? "daily_work.col.todays_sales" : "daily_work.col.todays_recovery"),
    regular: useLabel("daily_work.type.regular"),
    scheme: useLabel("daily_work.type.scheme"),
    mixed: useLabel("daily_work.type.mixed"),
    none: useLabel("daily_work.combined.none"),
    addDealer: useLabel("daily_work.action.add_dealer"),
    chooseDealer: useLabel("daily_work.add_dealer.choose"),
    cancel: useLabel("daily_work.action.cancel"),
    removeDealer: useLabel("daily_work.action.remove_dealer"),
    saveDraft: useLabel("daily_work.action.save_draft"),
    saveActuals: useLabel("daily_work.action.save_actuals"),
    saving: useLabel("daily_work.state.saving"),
    selectDealer: useLabel("daily_work.placeholder.select_dealer"),
    noMoreDealers: useLabel("daily_work.placeholder.no_more_dealers"),
    selectScheme: useLabel("daily_work.placeholder.select_scheme"),
    noApplicableSchemes: useLabel("daily_work.placeholder.no_applicable_schemes"),
    empty: useLabel(isSales ? "daily_work.empty.sales" : "daily_work.empty.recovery"),
    noSubmittedSection: useLabel("daily_work.report.no_submitted_section"),
    reschedule: useLabel("cn_requests.task.rescheduled"),
    confirmAutoTask: useLabel("daily_work.action.confirm_auto_task"),
    autoTaskConfirmed: useLabel("daily_work.state.auto_task_confirmed"),
    taskType: useLabel("daily_work.col.task_type"),
    taskTypeAuto: useLabel("daily_work.task_type.auto"),
    taskTypeCalendar: useLabel("daily_work.task_type.calendar"),
    sourceBilling: useLabel("daily_work.recovery_source.billing_exception"),
    sourceCn: useLabel("daily_work.recovery_source.cn_request"),
    autoLocked: useLabel("daily_work.auto_task.locked_hint"),
    rescheduleTip: useLabel("daily_work.billing_tasks.reschedule_tooltip"),
    taskTypeManual: useLabel("daily_work.task_type.manual"),
    taskTypeNone: useLabel("daily_work.combined.none"),
    legacyOutcome: useLabel("daily_work.outcome.legacy"),
    badgeRescheduled: useLabel("daily_work.outcome.badge_rescheduled"),
    badgeRescheduledOne: useLabel("daily_work.outcome.badge_rescheduled_count_one"),
    badgeRescheduledMany: useLabel("daily_work.outcome.badge_rescheduled_count_many"),
    badgeRescheduledNote: useLabel("daily_work.outcome.badge_rescheduled_count_note"),
    followUp: useLabel("daily_work.followup.label"), followUpPlaceholder: useLabel("daily_work.followup.placeholder"), followVisit: useLabel("daily_work.followup.visit"), followTelephonic: useLabel("daily_work.followup.telephonic"), followTele: useLabel("daily_work.followup.tele"),
  };

  const showResults = dailyWorkShowsResults(view);
  const today = currentBusinessDate();
  // The row's reported total: the sum of its Completed tasks' amounts (null until every task has a valid outcome). A LEGACY row (reported before outcomes) keeps its stored Actual — zero included — read-only.
  const rowActualText = (r: EditRow): string => { if (r.legacyOutcome) return r.todaysActual; const v = rowActualOf(r.tasks, today); return v == null ? "" : String(v); };
  const reportNoPlan = useReportNoPlan(workDate, view);
  const visibleRows = useMemo(
    () => visibleDailyWorkRows(rows, view, (row) => row.status !== "DRAFT" && row.status !== "NEW"),
    [rows, view],
  );

  // Dealers available to add = scoped dealers not already in a row.
  // A dealer stays selectable while it only has scheduled / rescheduled tasks: just its ONE directly entered (manual) row — or one already in a submitted batch — uses the slot.
  const usedIds = new Set([...rows.filter((r) => r.rowKind === "MANUAL").map((r) => r.dealerId), ...(data?.manualDealerIds ?? [])]);
  const available = (data?.availableDealers ?? []).filter((d) => !usedIds.has(d.id));

  // Combined summary — ALWAYS derived from the current dealer rows.
  const combined = useMemo(() => {
    const src: DailyWorkDealerRow[] = visibleRows.map((r) => ({
      dealerId: r.dealerId, monthlyPlan: r.monthlyPlan, actual: r.actual, pending: r.pending, todaysPlan: numOr0(r.todaysPlan),
      todaysActual: numOr0(rowActualText(r)), type: r.entryType,
    }));
    return combineDailyWorkRows(src, { dealer: L.dealer, dealers: L.dealers, task: L.task, tasks: L.tasks });
  }, [visibleRows, L.dealer, L.dealers, L.task, L.tasks, today]); // eslint-disable-line react-hooks/exhaustive-deps

  // Task Type (Daily Plan only) — a row is an Auto Task iff it carries a materialized Auto Task contribution
  // (the existing CN → DailyWorkEntry link exposed as materializedCnTasks). Sales never has an Auto Task source.
  const showTaskType = view === DailyWorkView.PLAN;
  const monthlyPlanWords = L.plan.trim().split(/\s+/);
  const autoEntryIds = useMemo(() => new Set((data?.materializedCnTasks ?? []).map((t) => t.entryId).filter((x): x is string => !!x)), [data?.materializedCnTasks]);
  // A row created from a Calendar Daily Task (CalendarEntry → DailyWorkEntry link) shows Task Type "Calendar".
  const calendarEntrySet = useMemo(() => new Set(data?.calendarEntryIds ?? []), [data?.calendarEntryIds]);
  // A row carrying a Billing Exception task (its own source link) is Auto — its SOURCE is the Recovery Type, not the Task Type. Everything is decided per ROW (= per task), never per dealer.
  const billingEntrySet = useMemo(() => new Set(data?.billingEntryIds ?? []), [data?.billingEntryIds]);
  const taskTypeCell = (entryId: string): string => taskTypeText(billingEntrySet.has(entryId) ? "AUTO" : rowTaskType(autoEntryIds.has(entryId), calendarEntrySet.has(entryId)), taskTypeL);
  const sourceText = (source: RecoverySource) => (source === "BILLING_EXCEPTION" ? L.sourceBilling : L.sourceCn);
  const taskTypeL: TaskTypeLabels = { auto: L.taskTypeAuto, manual: L.taskTypeManual, none: L.taskTypeNone, calendar: L.taskTypeCalendar };

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["daily-work", section, workDate] }); qc.invalidateQueries({ queryKey: ["daily-work-status", workDate] }); };
  const payloadRows = () => rows.filter((r) => r.rowKind === "MANUAL").map((r) => ({ dealerId: r.dealerId, ...(r.ownerId ? { ownerId: r.ownerId } : {}), todaysPlan: r.todaysPlan.trim() === "" ? undefined : numOr0(r.todaysPlan), entryType: r.entryType, schemeId: r.entryType === "SCHEME" ? r.schemeId || null : null, ...(r.followUpType ? { followUpType: r.followUpType } : {}) }));

  // AUTOSAVE — persist the current Daily Plan draft through the existing section save endpoint (current editable
  // batch, same authorization). Status is refreshed so the progress bar tracks saved data; section rows are NOT
  // refetched, so in-progress edits are never clobbered mid-typing.
  // Daily Report: the SAME autosave engine persists today's actuals on the already-submitted entries through the existing
  // /actual endpoint (it only updates actuals; it never finalizes the day). Plan keeps its own payload/endpoint.
  const isReport = view === DailyWorkView.REPORT;
  // Daily Report: the OUTCOME of every task of every submitted row (a draft — nothing is rescheduled / abandoned until the report is submitted). Only the fields of the chosen
  // outcome are sent. Recovery also carries the actual Payment Mode (null whenever the row's reported total is not positive) in the SAME call.
  const actualEntries = () => visibleRows.filter((r) => !r.legacyOutcome && r.tasks.some((u) => u.state === "DRAFT")).map((r) => ({
    entryId: r.entryId, units: outcomeUnitsPayload(r.tasks, today),
    ...(!isSales ? { paymentMode: paymentModeForActual(rowActualText(r), r.paymentMode) } : {}),
  }));
  const autosaveEnabled = isReport ? canEnterActual && !locked : view === DailyWorkView.PLAN && !locked;
  const draftKey = isReport ? `R|${JSON.stringify(actualEntries())}` : JSON.stringify(payloadRows());
  const autosave = useDailyAutosave(draftKey, autosaveEnabled, async () => {
    if (isReport) {
      const entries = actualEntries();
      if (entries.length > 0) refreshAfterReportSave(qc, workDate, await api.post<{ report?: ReportCompletionDto }>("/api/daily-work/actual", { section, workDate, entries }));
    } else {
      const sent = payloadRows();
      const hasRows = rows.length > 0; // every row of this section in the batch (manual and task rows) — what the status counts as "has data"
      await api.post("/api/daily-work/save", { section, workDate, rows: sent });
      // Dealer Visits (another section) only needs a refresh when the set of Visit dealers of THIS section changed; an amount edit or a repeated save must not trigger a refetch.
      const sig = sent.filter((r) => "followUpType" in r && r.followUpType === "VISIT").map((r) => r.dealerId).sort().join(",");
      const visitsChanged = sig !== visitSigRef.current;
      if (visitsChanged) { visitSigRef.current = sig; qc.invalidateQueries({ queryKey: ["daily-work", "SUMMARY", workDate] }); }
      // The plan status (progress bar / Submit gate) depends on whether this section has data at all, and on Visits (fed by Visit follow-ups). Typing an amount
      // changes neither, so it does not re-read the status; adding the first / removing the last row, or a Visit link change, does.
      const known = qc.getQueryData<StatusPayload>(STATUS_KEY(workDate))?.sections.find((x) => x.section === section);
      if (!known || known.hasData !== hasRows || visitsChanged) qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) });
    }
    setError(null);
  }, { onConflict: () => { qc.invalidateQueries({ queryKey: ["daily-work", section, workDate] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); } });
  useEffect(() => {
    if (!data || hydratedRef.current) return;
    // Wait for the server payload to seed local rows before establishing the persisted baseline. Otherwise the
    // pre-load empty editor is treated as the baseline and loading existing rows looks like a user edit.
    if (seedHydrationPendingRef.current) { seedHydrationPendingRef.current = false; return; }
    autosave.hydrate(draftKey);
    hydratedRef.current = true;
  }, [data, draftKey, autosave]);
  // Publish this section's Save Draft (its own autosave flush/state) to the Plan Type toolbar.
  useRegisterSaveDraft(autosaveEnabled, { flush: autosave.flush, saving: autosave.saving, failed: autosave.failed, savedAt: autosave.savedAt });

  // Explicit Auto Task confirmation. Confirms every still-unconfirmed materialized task for the dealer row in one
  // click; each call is server-idempotent and never completes the underlying payment task.
  const confirmMut = useMutation({
    mutationFn: async (tasks: CnTask[]) => {
      for (const task of tasks) {
        await api.post(`/api/cn-requests/${task.cnRequestId}/confirm-task`, { taskId: task.taskId ?? undefined });
      }
    },
    onSuccess: () => { setError(null); invalidate(); },
    onError: (e) => setError((e as Error).message),
  });
  const busy = confirmMut.isPending;

  const update = (i: number, patch: Partial<EditRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateEntry = (entryId: string, patch: Partial<EditRow>) => setRows((rs) => rs.map((r) => (r.entryId === entryId ? { ...r, ...patch } : r)));
  const updateUnit = (entryId: string, unitId: string, patch: Partial<UnitEdit>) => setRows((rs) => rs.map((r) => {
    if (r.entryId !== entryId) return r;
    const tasks = r.tasks.map((u) => (u.unitId === unitId ? { ...u, ...patch } : u));
    const v = rowActualOf(tasks, today);
    // A stored Payment Mode never outlives a non-positive reported recovery (it would reappear, unguessed, when the amount is positive again).
    return { ...r, tasks, paymentMode: v != null && v > 0 ? r.paymentMode : null };
  }));
  const removeRow = (entryId: string) => setRows((rs) => rs.filter((r) => !(r.entryId === entryId && r.rowKind === "MANUAL"))); // only the directly entered row can be removed
  const addDealer = (dealerId: string, picked?: { dealer: AvailableDealer; ownerId?: string }, extras?: AddDealerExtras) => {
    const d = picked?.dealer ?? available.find((x) => x.id === dealerId);
    if (!d) return;
    setRows((rs) => [...rs, { entryId: `new-${d.id}`, batchId: "", rowKind: "MANUAL", dealerId: d.id, dealerName: d.name, monthlyPlan: d.monthlyPlan, actual: d.actual, pending: d.pending, todaysPlan: "", entryType: "REGULAR", schemeId: "", recoverySource: null, autoAmount: 0, amountLocked: false, paymentMode: null, todaysActual: "", tasks: [], legacyOutcome: false, status: "NEW", followUpType: extras?.followUpType ?? "", ...(picked?.ownerId ? { ownerId: picked.ownerId } : {}) }]);
  };

  const showPaymentMode = !isSales && showResults;
  const columnCount = 5 + (showPaymentMode ? 1 : 0) + (showResults ? 1 : 0) + (showTaskType ? 1 : 0) + (view === DailyWorkView.PLAN ? 1 : 0);
  const compactRecovery = !isSales && view === DailyWorkView.PLAN;
  const compactSales = isSales && view === DailyWorkView.PLAN;

  if (isLoading) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-4">
      <div className="overflow-auto rounded-lg border bg-background">
        <Table className={cn("table-fixed", compactRecovery
          ? "min-w-[960px] [&_th]:w-auto [&_th]:px-2 [&_td]:px-2 [&_input]:ml-auto [&_input]:w-full [&_select]:w-full"
          : showResults
            // Daily REPORT: the columns are set by the <colgroup> below (Dealer wraps, the outcome column is wide enough for the dropdown + a readable amount); narrow screens scroll the table.
            ? cn("[&_th]:w-auto [&_th]:px-2 [&_td]:px-2", isSales ? "min-w-[1090px]" : "min-w-[1230px]")
            : isSales ? "min-w-[928px] [&_th]:w-auto [&_th]:px-3 [&_td]:px-3" : "min-w-[1072px]")}>
          {compactSales && <colgroup>
            {/* Six equally sized data columns, with a compact trailing action column. */}
            <col /><col /><col /><col /><col /><col />
            <col className="w-16" />
          </colgroup>}
          {/* Recovery Plan: Dealer absorbs the remaining width; all three row layers share these columns. */}
          {showResults && <colgroup data-testid="report-columns">
            <col className="w-[190px]" />
            <col className="w-[120px]" />
            <col className="w-[110px]" />
            <col className="w-[120px]" />
            <col className="w-[140px]" />
            <col className="w-[440px]" />
            {showPaymentMode && <col className="w-[140px]" />}
          </colgroup>}
          {compactRecovery && <colgroup>
            <col className="w-[220px]" />
            <col className="w-[88px]" />
            <col className="w-28" />
            <col className="w-24" />
            <col className="w-[120px]" />
            <col className="w-[188px]" />
            <col className="w-[96px]" />
          </colgroup>}
          <TableHeader>
            <TableRow>
              <TableHead className="w-60">{L.dealer}</TableHead>
              {showTaskType && <TableHead className="w-32">{L.taskType}</TableHead>}
              <TableHead className={cn("w-44 text-right", isSales && showTaskType && "text-[11px] leading-tight")}>
                {isSales ? (showTaskType ? <>{monthlyPlanWords.slice(0, 2).join(" ")}{monthlyPlanWords.length > 2 && <><br />{monthlyPlanWords.slice(2).join(" ")}</>}</> : L.plan) : <MonthlyRecoveryPlanHeader label={L.plan} />}
              </TableHead>
              <TableHead className="w-32 text-right">{L.pending}</TableHead>
              <TableHead className="w-36 text-right">{L.todaysPlan}</TableHead>
              <TableHead className="w-44">{L.type}</TableHead>
              {showResults && <TableHead className="w-36">{L.actual}</TableHead>}
              {showPaymentMode && <TableHead className="w-36">{L.paymentMode}</TableHead>}
              {view === DailyWorkView.PLAN && <TableHead className="w-16" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* COMBINED SUMMARY ROW — derived from dealer rows, visually distinct, non-editable. */}
            <TableRow className="border-b-2 bg-muted/40 font-semibold">
              <TableCell data-testid="combined-counts">{combined.dealerLabel}{combined.taskCount !== combined.dealerCount && ` · ${combined.taskLabel}`}</TableCell>
              {showTaskType && <TableCell>{L.none}</TableCell>}
              <TableCell className="text-right tabular-nums">{money(combined.monthlyPlan)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(combined.pending)}</TableCell>
              <TableCell className="text-right tabular-nums">{money(combined.todaysPlan)}</TableCell>
              <TableCell>{L.none}</TableCell>
              {showResults && <TableCell className="tabular-nums">{money(combined.todaysActual)}</TableCell>}
              {showPaymentMode && <TableCell>{L.none}</TableCell>}
              {view === DailyWorkView.PLAN && <TableCell />}
            </TableRow>

            {visibleRows.length === 0 ? (
              <TableRow><TableCell colSpan={columnCount} className="py-8 text-center text-muted-foreground">{showResults ? (reportNoPlan.is(section) ? <strong>{reportNoPlan.label}</strong> : L.noSubmittedSection) : L.empty}</TableCell></TableRow>
            ) : (
              visibleRows.map((r, i) => {
                const submitted = r.status !== "DRAFT" && r.status !== "NEW";
                const schemes = isSales ? salesSchemes : (recoverySchemesByDealer[r.dealerId] ?? []);
                const typeOptions = isSales || schemes.length > 0 || r.entryType === "SCHEME"
                  ? [{ value: "REGULAR", label: L.regular }, { value: "SCHEME", label: L.scheme }]
                  : [{ value: "REGULAR", label: L.regular }];
                const rowAutoTasks = (data?.materializedCnTasks ?? []).filter((task) => task.entryId === r.entryId);
                return (
                  <TableRow data-dealer-id={r.dealerId} data-entry-id={r.entryId} data-row-kind={r.rowKind} key={r.entryId}>
                    <TableCell className={cn("font-medium", (compactSales || compactRecovery || showResults) && "break-words")}><DealerName id={r.dealerId} name={r.dealerName} /><RowTaskInfo date={workDate} entryId={r.entryId} />{view === DailyWorkView.PLAN && r.rowKind === "MANUAL" && r.followUpType && <Badge variant="info" className="ml-2 whitespace-nowrap px-2 text-[11px] font-normal" data-follow-up={r.followUpType} title={`${L.followUp}: ${r.followUpType === "VISIT" ? L.followVisit : L.followTelephonic}`}>{r.followUpType === "VISIT" ? L.followVisit : L.followTele}</Badge>}{(data?.rescheduledEntryIds ?? []).includes(r.entryId) && <><Badge variant="warning" className="ml-2" data-testid="rescheduled-row-badge">{L.badgeRescheduled}</Badge>{(data?.rescheduleCounts?.[r.entryId] ?? 0) > 0 && (() => { const n = data!.rescheduleCounts![r.entryId]!; const tip = `${(n === 1 ? L.badgeRescheduledOne : L.badgeRescheduledMany).replace("{n}", String(n))}. ${L.badgeRescheduledNote}`; return <span role="img" aria-label={tip} title={tip} data-testid="rescheduled-count" className="ml-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-warning/15 px-1 text-[11px] font-semibold leading-none tabular-nums text-warning ring-1 ring-inset ring-warning/40">{n}</span>; })()}</>}{!isSales && !showTaskType && billingEntrySet.has(r.entryId) && <span className="ml-2 rounded bg-purple-500/15 px-1.5 py-0.5 text-xs font-normal text-purple-700 dark:text-purple-300">{taskTypeL.auto}</span>}</TableCell>
                    {/* Task Type — derived from the authoritative Auto Task contribution link (Daily Plan only). */}
                    {showTaskType && <TableCell data-task-type>{taskTypeCell(r.entryId)}</TableCell>}
                    {/* Monthly plan + pending are SOURCED and non-editable. */}
                    <TableCell className="text-right tabular-nums">{money(r.monthlyPlan)}</TableCell>
                    <TableCell className="text-right tabular-nums">{money(r.pending)}</TableCell>
                    {/* Today's Plan — editable until submitted. */}
                    <TableCell className="p-1 text-right">
                      <Input type="number" min={0} className={cn("h-8 w-full text-right", isSales && showTaskType && "ml-auto w-[57.5%] px-2", r.amountLocked && "cursor-default bg-muted/60 text-muted-foreground focus-visible:ring-0", planErrors.has(`${section}:${r.entryId}`) && !isValidTodaysPlan(r.todaysPlan) && "border-destructive focus-visible:ring-destructive")} aria-invalid={planErrors.has(`${section}:${r.entryId}`) && !isValidTodaysPlan(r.todaysPlan) ? true : undefined} placeholder="0" value={r.todaysPlan} disabled={busy || submitted} readOnly={r.amountLocked} aria-readonly={r.amountLocked || undefined} title={r.amountLocked ? L.autoLocked : undefined} data-auto-locked={r.amountLocked || undefined} onChange={(e) => { if (!r.amountLocked) updateEntry(r.entryId, { todaysPlan: e.target.value }); }} />
                    </TableCell>
                    {/* Scheme Recovery uses the dealer's existing enrolled/verified scheme-payment scope. */}
                    <TableCell className="p-1">
                      <div className="flex flex-col gap-1">
                        {r.recoverySource ? (
                          // Automatically generated task: the Recovery Type is its SOURCE — preselected, visible, locked. The stored classification (entryType) is untouched.
                          <NativeSelect
                            className="h-8 w-full"
                            disabled
                            aria-label={L.type}
                            data-recovery-source={r.recoverySource}
                            value={r.recoverySource}
                            options={[{ value: r.recoverySource, label: sourceText(r.recoverySource) }]}
                          />
                        ) : (
                          <NativeSelect
                            className={cn("h-8 w-full", isSales && showTaskType && "w-1/2 px-2")}
                            disabled={busy || submitted || r.rowKind === "TASK"}
                            value={r.entryType}
                            options={typeOptions}
                            onChange={(e) => updateEntry(r.entryId, { entryType: e.target.value as DailyWorkType, schemeId: e.target.value === "SCHEME" && schemes.length === 1 ? schemes[0].id : "" })}
                          />
                        )}
                        {!r.recoverySource && r.entryType === "SCHEME" && (
                          schemes.length === 0 ? (
                            <span className="text-[11px] text-destructive">{L.noApplicableSchemes}</span>
                          ) : (
                            <NativeSelect
                              className="h-8 w-full"
                              disabled={busy || submitted || r.rowKind === "TASK"}
                              placeholder={L.selectScheme}
                              value={r.schemeId}
                              options={schemes.map((s) => ({ value: s.id, label: s.name }))}
                              onChange={(e) => updateEntry(r.entryId, { schemeId: e.target.value })}
                            />
                          )
                        )}
                      </div>
                    </TableCell>
                    {/* Today's Sales/Recovery belongs to Daily Report and remains post-submit only. */}
                    {showResults && <TableCell className="p-1 align-top" data-testid="outcome-cell">
                      {r.legacyOutcome ? (
                        // Reported before outcomes were collected: the recorded Actual (possibly zero) is shown read-only — no outcome or reason is invented.
                        <div className="py-1 text-right" data-testid="legacy-actual"><div className="tabular-nums">{money(numOr0(r.todaysActual))}</div><div className="text-[11px] text-muted-foreground">{L.legacyOutcome}</div></div>
                      ) : (
                        <TaskOutcomeCell units={r.tasks} section={section} rowLabel={r.dealerName} today={today} disabled={busy || locked} onChange={(unitId, patch) => updateUnit(r.entryId, unitId, patch)} />
                      )}
                    </TableCell>}
                    {/* Payment Mode — HOW the actual recovery was received. Only selectable while Today's Recovery > 0; cleared otherwise. */}
                    {showPaymentMode && <TableCell className="p-1">
                      <RecoveryPaymentModeField
                        value={paymentModeForActual(rowActualText(r), r.paymentMode)}
                        disabled={busy || locked || r.legacyOutcome || !paymentModeApplies(rowActualText(r))}
                        onChange={(paymentMode) => updateEntry(r.entryId, { paymentMode })}
                      />
                    </TableCell>}
                    {view === DailyWorkView.PLAN && <TableCell className="text-right">
                      {!submitted && (
                        <div className={cn("flex items-center justify-end gap-1", compactRecovery && "flex-wrap")}>
                          {!isSales && rowAutoTasks.length > 0 && (() => {
                            const unconfirmed = rowAutoTasks.filter((task) => !task.confirmed);
                            return unconfirmed.length > 0 ? (
                              <Button size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" disabled={busy} onClick={() => confirmMut.mutate(unconfirmed)}>
                                <Check className="h-3.5 w-3.5" /> {L.confirmAutoTask}
                              </Button>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-success/10 px-2 py-0.5 text-xs font-medium text-success">
                                <Check className="h-3.5 w-3.5" /> {L.autoTaskConfirmed}
                              </span>
                            );
                          })()}
                          {!isSales && rowAutoTasks.length > 0 && (
                            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAutoTaskEntryId(r.entryId)} title={L.reschedule} aria-label={L.reschedule}>
                              <CalendarClock className="h-4 w-4" />
                            </Button>
                          )}
                          {/* Billing Exception task: this row IS one task, so its calendar icon moves only that task. */}
                          {!isSales && (data?.billingTasks ?? []).filter((t) => t.entryId === r.entryId).map((t) => (
                            <Button key={t.taskId} size="sm" variant="ghost" disabled={busy || locked} onClick={() => setBillingReschedule(t)} title={`${L.rescheduleTip} · ${money(t.amount)}`} aria-label={`${L.rescheduleTip} · ${money(t.amount)}`} data-testid="billing-reschedule-icon"><CalendarClock className="h-4 w-4" /></Button>
                          ))}
                          {/* A scheduled task can never be deleted from the plan (reschedule it instead); only the directly entered manual row can. */}
                          {r.rowKind === "MANUAL" && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => removeRow(r.entryId)} title={L.removeDealer} aria-label={L.removeDealer}><Trash2 className="h-4 w-4" /></Button>}
                        </div>
                      )}
                    </TableCell>}
                  </TableRow>
                );
              })
            )}
          </TableBody>
        </Table>
        {/* Add Dealer lives INSIDE the dealer container, below the rows, left-aligned (Scheme Planning pattern).
            Dealers are added one at a time through the modal — no permanent dropdown. */}
        {view === DailyWorkView.PLAN && (
          <div className="border-t p-3">
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)} disabled={busy || locked}><Plus className="h-4 w-4" /> {L.addDealer}</Button>
          </div>
        )}
      </div>

      {billingReschedule && (
        <BillingTaskRescheduleDialog
          task={billingReschedule}
          today={currentBusinessDate()}
          onClose={() => setBillingReschedule(null)}
          onDone={() => { setBillingReschedule(null); invalidate(); }}
        />
      )}
      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Save Draft + save status live in the Plan Type toolbar (via useRegisterSaveDraft) in both Plan and Report. */}

      {addOpen && (
        <AddDealerDialog
          available={available}
          owner={data?.canPickDealerOwner ? { section, taken: new Set(rows.filter((r) => r.rowKind === "MANUAL").map((r) => r.dealerId)) } : undefined}
          labels={{ title: L.addDealer, choose: L.chooseDealer, select: L.selectDealer, noMore: L.noMoreDealers, cancel: L.cancel, add: L.addDealer }}
          followUp={{ label: L.followUp, placeholder: L.followUpPlaceholder, options: [{ value: "VISIT", label: L.followVisit }, { value: "TELEPHONIC", label: L.followTelephonic }] }}
          onAdd={(id, picked, extras) => { addDealer(id, picked, extras); setAddOpen(false); }}
          onClose={() => setAddOpen(false)}
        />
      )}
      {autoTaskEntryId && (
        <MaterializedTaskRescheduleDialog
          tasks={(data?.materializedCnTasks ?? []).filter((task) => task.entryId === autoTaskEntryId)}
          onChanged={() => { setAutoTaskEntryId(null); invalidate(); qc.invalidateQueries({ queryKey: ["cn-tasks-pending"] }); }}
          onClose={() => setAutoTaskEntryId(null)}
        />
      )}
    </div>
  );
}

/**
 * Post-materialization reschedule dialog. Selecting a date only updates the PENDING date held in local state —
 * it never mutates the server. The reschedule (which reverses this task's contribution and moves it to the new
 * date) is applied ONLY when the SO clicks "Confirm Reschedule", and only for tasks whose date actually changed.
 * The server (scheduleCnTask) remains authoritative for ownership, expiry, Sunday and finalized-day validation.
 */
function MaterializedTaskRescheduleDialog({ tasks, onChanged, onClose }: { tasks: CnTask[]; onChanged: () => void; onClose: () => void }) {
  const L = {
    title: useLabel("daily_work.container.cn_tasks"),
    dealer: useLabel("cn_requests.task.dealer"),
    amount: useLabel("cn_requests.task.amount"),
    taskDate: useLabel("cn_requests.task.task_date"),
    close: useLabel("daily_work.action.cancel"),
    confirmReschedule: useLabel("daily_work.action.confirm_reschedule"),
    sundayInvalid: useLabel("cn_requests.validation.task_date_sunday"),
  };
  const taskKey = (task: CnTask) => task.taskId ?? task.cnRequestId;
  // Pending (unsaved) date per task, seeded from the current server date. Never written to the server on change.
  const [pendingDates, setPendingDates] = useState<Record<string, string>>(
    () => Object.fromEntries(tasks.map((task) => [taskKey(task), task.taskDate ?? ""])),
  );
  const scheduleMut = useMutation({
    mutationFn: async () => {
      // Apply only the tasks whose pending date differs from their current date, sequentially (each reschedule
      // re-locks the shared Recovery row). Sunday selections are rejected client-side for UX; the server re-checks.
      const changed = tasks.filter((task) => {
        const next = pendingDates[taskKey(task)];
        return next && next !== (task.taskDate ?? "");
      });
      for (const task of changed) {
        const next = pendingDates[taskKey(task)];
        if (isCnSundayDateKey(next)) throw new Error(L.sundayInvalid);
        await api.post(`/api/cn-requests/${task.cnRequestId}/task-date`, { taskId: task.taskId ?? undefined, taskDate: next });
      }
    },
    onSuccess: onChanged,
    onError: (error) => alert((error as Error).message),
  });
  const today = currentBusinessDate();
  // Confirm is enabled only when at least one task has a valid, non-Sunday, changed date (equal dates = no-op).
  const hasValidChange = tasks.some((task) => {
    const next = pendingDates[taskKey(task)];
    return !!next && next !== (task.taskDate ?? "") && !isCnSundayDateKey(next);
  });
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-2xl">
        <DialogHeader><DialogTitle>{L.title}</DialogTitle></DialogHeader>
        <div className="overflow-x-auto rounded-lg border">
          <Table>
            <TableHeader><TableRow><TableHead>{L.dealer}</TableHead><TableHead className="text-right">{L.amount}</TableHead><TableHead>{L.taskDate}</TableHead></TableRow></TableHeader>
            <TableBody>{tasks.map((task) => (
              <TableRow data-dealer-id={task.dealerId} key={taskKey(task)}>
                <TableCell><DealerName id={task.dealerId} name={task.partyName} /></TableCell>
                <TableCell className="text-right tabular-nums">{task.recoveryAmount == null ? "—" : money(task.recoveryAmount)}</TableCell>
                <TableCell><DateInputDMY
                  aria-label={`${L.taskDate} — ${task.partyName}`}
                  className="w-40" min={task.acceptanceDate ?? undefined} max={task.expiryDate ?? undefined}
                  value={pendingDates[taskKey(task)] ?? ""} disabled={scheduleMut.isPending || (task.expiryDate != null && today > task.expiryDate)}
                  onChange={(next) => {
                    // Update the pending date only — NO server mutation here.
                    setPendingDates((prev) => ({ ...prev, [taskKey(task)]: next }));
                  }}
                /></TableCell>
              </TableRow>
            ))}</TableBody>
          </Table>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose} disabled={scheduleMut.isPending}>{L.close}</Button>
          <Button onClick={() => scheduleMut.mutate()} disabled={scheduleMut.isPending || !hasValidChange}>{L.confirmReschedule}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Add Dealer modal — mirrors the Scheme Planning "Choose Dealer" interaction. The dealer dropdown lives here,
 * not on the page; dealers are added one at a time and the caller keeps the button available for the next one.
 * Options are the section's existing `available` dealers (scoped, already-added excluded) — no new data source.
 */
interface DealerChoicesResponse { section: "SALES" | "RECOVERY" | "VISITS"; owners: { id: string; name: string }[]; ownerId: string; dealers: AvailableDealer[] }
export interface AddDealerExtras { followUpType?: "VISIT" | "TELEPHONIC"; purpose?: string }
export function AddDealerDialog({ available, labels, onAdd, onClose, owner, followUp, purpose }: {
  available: { id: string; name: string }[];
  labels: { title: string; choose: string; select: string; noMore: string; cancel: string; add: string };
  onAdd: (dealerId: string, picked?: { dealer: AvailableDealer; ownerId?: string }, extras?: AddDealerExtras) => void;
  onClose: () => void;
  /** Sales / Recovery / Visits for a Regional Manager only: the Sales Officer filter. `taken` = dealers whose one entry this editor already holds. */
  owner?: { section: "SALES" | "RECOVERY" | "VISITS"; taken: ReadonlySet<string> };
  /** Sales / Recovery only: a compulsory Follow-up Type dropdown (Visit | Telephonic). Every other caller of this dialog never passes it and is unaffected. */
  followUp?: { label: string; placeholder: string; options: { value: "VISIT" | "TELEPHONIC"; label: string }[] };
  /** Relationship visits only: a compulsory free-text purpose (blank or whitespace-only is refused). */
  purpose?: { label: string; placeholder: string; required: string };
}) {
  const [dealerId, setDealerId] = useState("");
  const [followUpValue, setFollowUpValue] = useState("");
  const [purposeValue, setPurposeValue] = useState("");
  const [purposeTouched, setPurposeTouched] = useState(false);
  const [ownerId, setOwnerId] = useState(""); // "" = My Dealers
  const tags = useDealerMarkers();
  const L = {
    owner: useLabel("daily_work.add_dealer.owner"), mine: useLabel("daily_work.add_dealer.my_dealers"), search: useLabel("daily_work.add_dealer.search"), searchLabel: useLabel("daily_work.add_dealer.search_label"),
    noMatch: useLabel("daily_work.add_dealer.no_match"), loading: useLabel("daily_work.add_dealer.loading"), failed: useLabel("daily_work.add_dealer.failed"),
  };
  // One request per owner (the key carries the owner): a late answer for a previously chosen officer can never replace the current list.
  const choices = useQuery<DealerChoicesResponse>({
    queryKey: ["dealer-choices", owner?.section, ownerId], enabled: !!owner,
    queryFn: () => api.get<DealerChoicesResponse>(`/api/daily-work/dealer-choices?section=${owner!.section}${ownerId ? `&ownerId=${encodeURIComponent(ownerId)}` : ""}`),
    gcTime: 0, retry: false,
  });
  const ready = !owner || (!choices.isFetching && !choices.isError && choices.data !== undefined && choices.data.ownerId === (ownerId || choices.data.ownerId));
  const pool: AvailableDealer[] = owner
    ? (ready ? (choices.data?.dealers ?? []).filter((d) => !owner.taken.has(d.id)) : [])
    : available.map((d) => ({ id: d.id, name: d.name, monthlyPlan: 0, actual: 0, pending: 0 }));
  const ordered = taggedDealersFirst(pool, (d) => d.id, tags); // existing rule: tagged dealers first, then the server's alphabetical order
  const options = ordered.map((d) => ({ value: d.id, label: `${d.name}${(tags[d.id] ?? []).map((t) => (t.markerType === "TEXT" ? ` [${t.marker}]` : ` ${t.marker}`)).join("")}` }));
  const chosen = ready ? pool.find((d) => d.id === dealerId) : undefined; // only an existing, currently offered dealer id can ever be added
  const ownerOptions = [{ value: "", label: L.mine }, ...(choices.data?.owners ?? []).map((o) => ({ value: o.id, label: o.name }))];
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader><DialogTitle>{labels.title}</DialogTitle></DialogHeader>
        <div className="space-y-3">
          {owner && (
            <div className="space-y-2">
              <Label>{L.owner}</Label>
              <NativeSelect aria-label={L.owner} data-testid="dealer-owner" value={ownerId} options={ownerOptions} onChange={(e) => { setOwnerId(e.target.value); setDealerId(""); }} />
            </div>
          )}
          <div className="space-y-2">
            <Label>{labels.choose}</Label>
            <SearchableDropdown
              ariaLabel={labels.choose} searchLabel={L.searchLabel} searchPlaceholder={L.search} placeholder={owner && !ready && !choices.isError ? L.loading : labels.select}
              emptyText={labels.noMore} noMatchText={L.noMatch} options={options} value={ready ? dealerId : ""} onChange={setDealerId} disabled={!ready}
            />
            {owner && choices.isError && <p role="alert" className="text-xs text-destructive" data-testid="dealer-choices-error">{L.failed}</p>}
          </div>
          {followUp && (
            <div className="space-y-2">
              <Label>{followUp.label} *</Label>
              <NativeSelect aria-label={followUp.label} data-testid="follow-up-type" value={followUpValue} options={[{ value: "", label: followUp.placeholder }, ...followUp.options]} onChange={(e) => setFollowUpValue(e.target.value)} />
            </div>
          )}
          {purpose && (
            <div className="space-y-2">
              <Label>{purpose.label} *</Label>
              <Textarea aria-label={purpose.label} data-testid="visit-purpose" rows={3} maxLength={1000} placeholder={purpose.placeholder} value={purposeValue} aria-invalid={purposeTouched && purposeValue.trim() === ""} onChange={(e) => { setPurposeValue(e.target.value); setPurposeTouched(true); }} />
              {purposeTouched && purposeValue.trim() === "" && <p role="alert" className="text-xs text-destructive" data-testid="visit-purpose-error">{purpose.required}</p>}
            </div>
          )}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{labels.cancel}</Button>
          <Button disabled={!chosen || (!!followUp && followUpValue === "") || (!!purpose && purposeValue.trim() === "")} onClick={() => {
            if (!chosen) return;
            const picked = owner ? { dealer: chosen, ownerId: ownerId || undefined } : undefined;
            if (followUp || purpose) onAdd(chosen.id, picked, { ...(followUp ? { followUpType: followUpValue as "VISIT" | "TELEPHONIC" } : {}), ...(purpose ? { purpose: purposeValue.trim() } : {}) });
            else onAdd(chosen.id, picked); // dialogs without the new fields behave exactly as before
          }}>{labels.add}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ==================================== SECTION 3 — Dealer Appointment ==================================== */

interface ApptRowDto {
  entryId: string; batchId: string; rowId: string; monthlyPlanId: string | null; marketId: string | null; marketName: string; dealerName: string; legacy: boolean;
  monthlyStatus: string | null; resultEventId: string | null; reportedDealerName: string; status: "APPOINTED" | "NOT_APPOINTED" | null; rowStatus: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED";
}
interface EligibleMarketDto { monthlyPlanId: string; marketId: string; marketName: string; monthlyStatus: string }
interface ApptPayload {
  section: "APPOINTMENT"; workDate: string; partyPlanningEnabled: boolean; canEnterStatus: boolean; eligibleMarkets: EligibleMarketDto[]; monthlyDealerPlan: number; pending: number; rows: ApptRowDto[]; calendarEntryIds?: string[];
}
interface ApptEditRow {
  entryId: string; batchId: string; rowId: string; monthlyPlanId: string; marketName: string; dealerName: string; legacy: boolean; monthlyStatus: string | null; resultEventId: string | null;
  /** Daily Report: the reported dealer name. Temporary report input until a result is saved; always blank for Not Appointed. */
  reportedDealerName: string;
  status: "APPOINTED" | "NOT_APPOINTED" | ""; rowStatus: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" | "NEW";
}

let apptSeq = 0;
const newApptRow = (connected = true): ApptEditRow => { const rowId = `new-${Date.now()}-${apptSeq++}`; return { entryId: rowId, batchId: "", rowId, monthlyPlanId: "", marketName: "", dealerName: "", legacy: !connected, monthlyStatus: null, resultEventId: null, reportedDealerName: "", status: "", rowStatus: "NEW" }; };

/**
 * Daily Report → "Appointed": opens the Monthly Planning status dialog (the very same StatusDialog) inside Daily Work. Its final save goes to ONE endpoint that runs the owner's
 * "Doc Send By SO" transition and stores the Daily Work result together; opening / ticking / Continue never save anything. An entry that already progressed has no owner step left:
 * it shows its current status and records the result without a second transition.
 */
function AppointedPopup({ row, workDate, onClose, onDone }: { row: ApptEditRow; workDate: string; onClose: () => void; onDone: () => void }) { // the entered dealer name travels WITH the final save only
  const L = {
    unavailable: useLabel("daily_work.appointment.popup_unavailable"), title: useLabel("daily_work.appointment.progressed_title"), message: useLabel("daily_work.appointment.progressed_message"),
    confirm: useLabel("daily_work.appointment.progressed_confirm"), cancel: useLabel("daily_work.action.cancel"),
  };
  const { data: plan, error, isLoading } = useQuery<MonthlyPlanDto>({
    queryKey: ["daily-work", "appointment-plan", row.monthlyPlanId],
    queryFn: () => api.get<MonthlyPlanDto>(`/api/daily-work/appointment-plan?id=${encodeURIComponent(row.monthlyPlanId)}`),
    staleTime: 0, gcTime: 0, retry: false,
  });
  const save = (sent?: unknown) => api.post("/api/daily-work/appointed", { workDate, entryId: row.entryId, dealerName: row.reportedDealerName, ...(sent ? { sent } : {}) });
  const [failure, setFailure] = useState<string | null>(null);
  const progressed = useMutation({ mutationFn: () => save(), onSuccess: onDone, onError: (e) => setFailure((e as Error).message) });
  if (isLoading) return null;
  if (error || !plan) {
    return (
      <Dialog open onOpenChange={(open) => !open && onClose()}>
        <DialogContent className="max-w-sm"><DialogHeader><DialogTitle>{row.marketName}</DialogTitle></DialogHeader>
          <p role="alert" className="text-sm text-destructive">{(error as Error | null)?.message ?? L.unavailable}</p>
          <DialogFooter><Button variant="outline" onClick={onClose}>{L.cancel}</Button></DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  if (plan.allowedStatuses.length === 0) {
    return (
      <Dialog open onOpenChange={(open) => !open && !progressed.isPending && onClose()}>
        <DialogContent className="max-w-md" data-testid="appointed-progressed">
          <DialogHeader><DialogTitle>{L.title.replace("{market}", plan.marketName)}</DialogTitle></DialogHeader>
          <p className="text-sm">{L.message.replace("{status}", plan.statusLabel)}</p>
          {failure && <p role="alert" className="text-sm text-destructive">{failure}</p>}
          <DialogFooter>
            <Button variant="outline" disabled={progressed.isPending} onClick={onClose}>{L.cancel}</Button>
            <Button disabled={progressed.isPending || plan.opStatus === "REJECTED"} onClick={() => { setFailure(null); progressed.mutate(); }}>{L.confirm}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }
  return <StatusDialog plan={plan} onClose={onClose} onChanged={onDone} submit={(body) => save((body as { sent?: unknown }).sent)} />;
}

function AppointmentSection({ workDate, view, locked }: { workDate: string; view: DailyWorkViewType; locked: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<ApptPayload>({
    queryKey: ["daily-work", "APPOINTMENT", workDate, view],
    queryFn: () => api.get<ApptPayload>(`/api/daily-work?section=APPOINTMENT&view=${view}&date=${workDate}`),
  });

  const partyPlanningEnabled = data?.partyPlanningEnabled ?? false;
  const [rows, setRows] = useState<ApptEditRow[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [appointedFor, setAppointedFor] = useState<ApptEditRow | null>(null);
  const hydratedRef = useRef(false);
  const seedHydrationPendingRef = useRef(false);
  useEffect(() => {
    if (!data) return;
    setRows(data.rows.map((r) => ({ entryId: r.entryId, batchId: r.batchId, rowId: r.rowId, monthlyPlanId: r.monthlyPlanId ?? "", marketName: r.marketName, dealerName: r.dealerName, legacy: r.legacy, monthlyStatus: r.monthlyStatus, resultEventId: r.resultEventId, reportedDealerName: r.reportedDealerName ?? "", status: r.status ?? "", rowStatus: r.rowStatus })));
    hydratedRef.current = false;
    seedHydrationPendingRef.current = true;
  }, [data]);

  const canEnterStatus = data?.canEnterStatus ?? false;
  const L = {
    incomplete: useLabel("daily_work.validation.appointment_details_required"),
    dealer: useLabel("col.dealer"), dealers: useLabel("daily_work.count.dealers"),
    manualDealerPlaceholder: useLabel("daily_work.placeholder.dealer_name"), manualMarketPlaceholder: useLabel("daily_work.placeholder.market"),
    addDealer: useLabel("daily_work.action.add_row"), work: useLabel("daily_work.col.todays_appointment"),
    market: useLabel("daily_work.appointment.market"), markets: useLabel("daily_work.count.markets"),
    plan: useLabel("daily_work.appointment.monthly_dealer_plan"), pending: useLabel("daily_work.appointment.pending"),
    status: useLabel("daily_work.appointment.result"), selectResult: useLabel("daily_work.appointment.select_result"),
    appointed: useLabel("daily_work.appointment.result_appointed"), notAppointed: useLabel("daily_work.appointment.result_not_appointed"),
    addMarket: useLabel("daily_work.appointment.add_market"), selectMarket: useLabel("daily_work.appointment.select_market"), searchMarket: useLabel("daily_work.appointment.search_market"), searchMarketPlaceholder: useLabel("daily_work.appointment.search_market_placeholder"),
    noMarketsFound: useLabel("daily_work.appointment.no_markets_found"), noApproved: useLabel("daily_work.appointment.no_approved_markets"),
    dealerName: useLabel("daily_work.appointment.dealer_name"), dealerNamePlaceholder: useLabel("daily_work.appointment.dealer_name_placeholder"),
    legacyDealer: useLabel("daily_work.appointment.legacy_dealer"), monthlyStatus: useLabel("daily_work.appointment.monthly_status"),
    none: useLabel("daily_work.combined.none"), removeRow: useLabel("daily_work.action.remove_row"),
    noSubmittedSection: useLabel("daily_work.report.no_submitted_section"),
    taskType: useLabel("daily_work.col.task_type"),
    taskTypeAuto: useLabel("daily_work.task_type.auto"), taskTypeManual: useLabel("daily_work.task_type.manual"), taskTypeCalendar: useLabel("daily_work.task_type.calendar"),
  };

  const showResults = dailyWorkShowsResults(view);
  const reportNoPlan = useReportNoPlan(workDate, view);
  const showTaskType = view === DailyWorkView.PLAN;
  const visibleRows = useMemo(
    () => visibleDailyWorkRows(rows, view, (row) => row.rowStatus !== "DRAFT" && row.rowStatus !== "NEW"),
    [rows, view],
  );
  const eligible = data?.eligibleMarkets ?? [];
  const incompleteRows = visibleRows.some((r) => !r.monthlyPlanId && (!r.dealerName.trim() || !r.marketName.trim()));

  const combined = useMemo(() => {
    const src: AppointmentRow[] = visibleRows.map((r) => ({ marketName: r.marketName, status: r.status === "" ? null : r.status }));
    return combineAppointmentRows(src, { dealer: L.dealer, dealers: L.dealers, market: L.market, markets: L.markets });
  }, [visibleRows, L.dealer, L.dealers, L.market, L.markets]);

  // Dealer Appointment has no Auto Task source: a row is Calendar (from a Calendar Daily Task) or Manual.
  const taskTypeL: TaskTypeLabels = { auto: L.taskTypeAuto, manual: L.taskTypeManual, none: L.none, calendar: L.taskTypeCalendar };

  // Persist explicitly added rows even while incomplete. The submit boundary validates them; silently
  // dropping a blank/partial row here could submit an older saved version instead of the visible draft.
  const payloadRows = () => rows.map((r) => (r.legacy
    ? { rowId: r.rowId, dealerName: r.dealerName, marketName: r.marketName }
    : { rowId: r.rowId, ...(r.monthlyPlanId ? { monthlyPlanId: r.monthlyPlanId } : {}) }));

  const isReport = view === DailyWorkView.REPORT;
  // The result autosave carries ONLY verified choices: Not Appointed (any row), and an Appointed that was already recorded (an echo). A new Appointed on a linked row never travels here.
  // The reported dealer name rides along ONLY with Appointed (a recorded one, or a legacy row); Not Appointed carries none — the server clears it anyway.
  const statusEntries = () => visibleRows.filter((r) => r.status !== "" && (r.legacy || r.status === "NOT_APPOINTED" || r.resultEventId !== null || r.status === "APPOINTED"))
    .map((r) => (r.status === "APPOINTED" ? { entryId: r.entryId, status: r.status, dealerName: r.reportedDealerName } : { entryId: r.entryId, status: r.status }));
  const autosaveEnabled = !!data && (isReport ? canEnterStatus && !locked : view === DailyWorkView.PLAN && !locked);
  const draftKey = `${partyPlanningEnabled}|${isReport ? `R|${JSON.stringify(statusEntries())}` : JSON.stringify(payloadRows())}`;
  const autosave = useDailyAutosave(draftKey, autosaveEnabled, async () => {
    if (isReport) { const entries = statusEntries(); if (entries.length > 0) refreshAfterReportSave(qc, workDate, await api.post<{ report?: ReportCompletionDto }>("/api/daily-work/actual", { section: "APPOINTMENT", workDate, entries })); }
    else await api.post("/api/daily-work/save", { section: "APPOINTMENT", workDate, partyPlanningEnabled, rows: payloadRows() });
    setError(null);
    if (!isReport) qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); // a report save already updated the status from its response
  }, { onConflict: () => { qc.invalidateQueries({ queryKey: ["daily-work", "APPOINTMENT", workDate] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); } });
  useEffect(() => {
    if (!data || hydratedRef.current) return;
    if (seedHydrationPendingRef.current) { seedHydrationPendingRef.current = false; return; }
    autosave.hydrate(draftKey);
    hydratedRef.current = true;
  }, [data, draftKey, autosave]);
  useRegisterSaveDraft(autosaveEnabled, { flush: autosave.flush, saving: autosave.saving, failed: autosave.failed, savedAt: autosave.savedAt });
  const busy = false; // autosave never disables the inputs mid-edit

  const pickMarket = (i: number, monthlyPlanId: string) => {
    const m = eligible.find((x) => x.monthlyPlanId === monthlyPlanId);
    setRows((rs) => rs.map((r, j) => (j === i ? { ...r, monthlyPlanId, marketName: m?.marketName ?? "", monthlyStatus: m?.monthlyStatus ?? null } : r)));
  };
  const updateRow = (entryId: string, patch: Partial<ApptEditRow>) => setRows((rs) => rs.map((r) => (r.entryId === entryId ? { ...r, ...patch } : r)));
  const taken = new Set(rows.map((r) => r.monthlyPlanId).filter((id) => id !== ""));
  const addRow = () => setRows((rs) => [...rs, newApptRow(partyPlanningEnabled)]);
  const removeRow = (i: number) => setRows((rs) => rs.filter((_, j) => j !== i));
  const chooseResult = (r: ApptEditRow, value: string) => {
    if (value === "APPOINTED" && !r.legacy && partyPlanningEnabled) { setAppointedFor(r); return; } // verified only by the popup's final save
    // Not Appointed clears the name (and the input is disabled for that result); a legacy row's Appointed keeps whatever was typed.
    updateRow(r.entryId, { status: value as ApptEditRow["status"], ...(value === "NOT_APPOINTED" ? { reportedDealerName: "" } : {}) });
  };
  if (isLoading) return <Skeleton className="h-64 w-full" />;

  const hasRows = visibleRows.some((r) => r.monthlyPlanId !== "" || r.legacy);
  const noApprovedMarkets = partyPlanningEnabled && view === DailyWorkView.PLAN && eligible.length === 0 && !hasRows;
  const colCount = (partyPlanningEnabled ? 3 : 5) + (showResults ? (partyPlanningEnabled ? 2 : 1) : 0) + (showTaskType ? 1 : 0); // Market, [Task Type], [Dealer Name], Monthly Dealer Plan, Pending, [Result]

  return (
    <div className="space-y-4">
      <div className="overflow-auto rounded-lg border bg-background">
        <Table className={cn("table-fixed", showResults ? "min-w-[1000px]" : "min-w-[760px]")}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-72">{partyPlanningEnabled ? L.market : L.dealer}</TableHead>
              {showTaskType && <TableHead className="w-28">{L.taskType}</TableHead>}
              {!partyPlanningEnabled && <TableHead className="w-52">{L.market}</TableHead>}
              {showResults && partyPlanningEnabled && <TableHead className="w-56">{L.dealerName}</TableHead>}
              <TableHead className="w-40 text-right">{L.plan}</TableHead>
              <TableHead className="w-28 text-right">{L.pending}</TableHead>
              {!partyPlanningEnabled && <TableHead className="w-48">{L.work}</TableHead>}
              {showResults && <TableHead className="w-48">{L.status}</TableHead>}
              {view === DailyWorkView.PLAN && <TableHead className="w-16" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Summary row: the MONTHLY totals (unique approved markets / markets whose monthly workflow is unfinished). Rows below never repeat them. */}
            <TableRow className="border-b-2 bg-muted/40 font-semibold" data-testid="appointment-summary">
              <TableCell>{partyPlanningEnabled ? combined.marketLabel : combined.dealerLabel}</TableCell>
              {showTaskType && <TableCell>{L.none}</TableCell>}
              {!partyPlanningEnabled && <TableCell>{L.none}</TableCell>}
              {showResults && partyPlanningEnabled && <TableCell>{L.none}</TableCell>}
              <TableCell className="text-right tabular-nums" data-testid="monthly-dealer-plan">{partyPlanningEnabled && data ? data.monthlyDealerPlan : L.none}</TableCell>
              <TableCell className="text-right tabular-nums" data-testid="monthly-pending">{partyPlanningEnabled && data ? data.pending : L.none}</TableCell>
              {!partyPlanningEnabled && <TableCell>{L.none}</TableCell>}
              {showResults && <TableCell>{L.none}</TableCell>}
              {view === DailyWorkView.PLAN && <TableCell />}
            </TableRow>

            {noApprovedMarkets ? (
              <TableRow><TableCell colSpan={colCount + (view === DailyWorkView.PLAN ? 1 : 0)} className="py-8 text-center text-muted-foreground" data-testid="no-approved-markets">{L.noApproved}</TableCell></TableRow>
            ) : visibleRows.length === 0 ? (
              <TableRow><TableCell colSpan={colCount + (view === DailyWorkView.PLAN ? 1 : 0)} className="py-8 text-center text-muted-foreground">{showResults ? (reportNoPlan.is("APPOINTMENT") ? <strong>{reportNoPlan.label}</strong> : L.noSubmittedSection) : L.none}</TableCell></TableRow>
            ) : visibleRows.map((r) => {
              const i = rows.findIndex((x) => x.entryId === r.entryId);
              const submitted = r.rowStatus !== "DRAFT" && r.rowStatus !== "NEW";
              const options = eligible.filter((m) => m.monthlyPlanId === r.monthlyPlanId || !taken.has(m.monthlyPlanId)).map((m) => ({ value: m.monthlyPlanId, label: m.marketName }));
              const resultLocked = !r.legacy && r.status === "APPOINTED"; // Appointed moved the monthly status: it is not reversible from here
              return (
                <TableRow key={r.entryId} data-market-plan-id={r.monthlyPlanId || undefined}>
                  <TableCell className="p-1 align-top">
                    {!partyPlanningEnabled ? (
                      <Input className="h-8 w-full" aria-label={L.dealer} placeholder={L.manualDealerPlaceholder} value={r.dealerName || (!r.legacy ? r.reportedDealerName : "")} disabled={busy || locked || submitted || !r.legacy} onChange={(e) => updateRow(r.entryId, { dealerName: e.target.value })} />
                    ) : submitted || r.legacy ? (
                      // Submitted / legacy rows show the stored market (a display snapshot linked by plan id) read-only; a legacy typed dealer keeps its name beneath.
                      <div className="px-2 py-1.5 text-sm font-medium">
                        {r.marketName || L.none}
                        {r.legacy && r.dealerName && <span className="block text-xs font-normal text-muted-foreground">{L.legacyDealer}: {r.dealerName}</span>}
                      </div>
                    ) : (
                      <SearchableDropdown ariaLabel={L.market} searchLabel={L.searchMarket} searchPlaceholder={L.searchMarketPlaceholder} placeholder={L.selectMarket} emptyText={L.noApproved} noMatchText={L.noMarketsFound} options={options} value={r.monthlyPlanId} disabled={busy || locked} onChange={(v) => pickMarket(i, v)} />
                    )}
                    <RowTaskInfo date={workDate} entryId={r.entryId} />
                  </TableCell>
                  {/* Task Type — Dealer Appointment has no Auto Task source: a row is Calendar (from a Calendar Daily Task) or Manual. */}
                  {showTaskType && <TableCell className="align-middle">{taskTypeText(rowTaskType(false, (data?.calendarEntryIds ?? []).includes(r.entryId)), taskTypeL)}</TableCell>}
                  {!partyPlanningEnabled && <TableCell className="p-1"><Input className="h-8 w-full" aria-label={L.market} placeholder={L.manualMarketPlaceholder} value={r.marketName} disabled={busy || locked || submitted || !r.legacy} onChange={(e) => updateRow(r.entryId, { marketName: e.target.value })} /></TableCell>}
                  {/* Dealer Name (Daily Report only): report information entered before / after the result. Blank and disabled for Not Appointed; read-only once the day is final. */}
                  {showResults && partyPlanningEnabled && <TableCell className="p-1 align-middle">
                    {locked ? (
                      <div className="px-2 py-1.5 text-sm" data-testid="reported-dealer-name">{r.reportedDealerName || L.none}</div>
                    ) : (
                      <Input
                        className="h-8 w-full" aria-label={L.dealerName} placeholder={L.dealerNamePlaceholder} maxLength={200}
                        value={r.status === "NOT_APPOINTED" ? "" : r.reportedDealerName}
                        disabled={busy || r.status === "NOT_APPOINTED"}
                        onChange={(e) => updateRow(r.entryId, { reportedDealerName: e.target.value })}
                      />
                    )}
                  </TableCell>}
                  <TableCell className="text-right text-muted-foreground">{L.none}</TableCell>
                  <TableCell className="text-right text-muted-foreground">{L.none}</TableCell>
                  {!partyPlanningEnabled && <TableCell className="text-muted-foreground">{L.none}</TableCell>}
                  {/* The result belongs to Daily Report and remains post-submit only. No default: a new report row starts empty. */}
                  {showResults && <TableCell className="p-1 align-middle">
                    <NativeSelect
                      className="h-8 w-full"
                      aria-label={L.status}
                      disabled={busy || locked || resultLocked}
                      placeholder={L.selectResult}
                      value={r.status}
                      options={[{ value: "APPOINTED", label: L.appointed }, { value: "NOT_APPOINTED", label: L.notAppointed }]}
                      onChange={(e) => chooseResult(r, e.target.value)}
                    />
                  </TableCell>}
                  {view === DailyWorkView.PLAN && <TableCell className="text-right">
                    {!submitted && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy || locked} onClick={() => removeRow(i)} title={L.removeRow} aria-label={L.removeRow}><Trash2 className="h-4 w-4" /></Button>}
                  </TableCell>}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {view === DailyWorkView.PLAN && incompleteRows && <p role="alert" className="text-sm text-destructive">{L.incomplete}</p>}
      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Save Draft + save status live in the Plan Type toolbar (Plan and Report); Add Market stays here for PLAN. */}
      {view === DailyWorkView.PLAN && (
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" onClick={addRow} disabled={busy || locked || (partyPlanningEnabled && (eligible.length === 0 || eligible.every((m) => taken.has(m.monthlyPlanId))))}><Plus className="h-4 w-4" /> {partyPlanningEnabled ? L.addMarket : L.addDealer}</Button>
        </div>
      )}
      {appointedFor && partyPlanningEnabled && (
        <AppointedPopup
          row={appointedFor}
          workDate={workDate}
          onClose={() => setAppointedFor(null)}
          onDone={() => {
            setAppointedFor(null);
            // Refresh everything the recorded transition touches: this report, the section / report completion, and the Monthly Planning views and counts.
            qc.invalidateQueries({ queryKey: ["daily-work", "APPOINTMENT", workDate] });
            qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) });
            for (const key of ["party-monthly", "party-monthly-plans", "party-monthly-sheet", "calendar", "calendar-upcoming"]) void qc.invalidateQueries({ queryKey: [key] });
          }}
        />
      )}
    </div>
  );
}

/* ==================================== SECTION 4 — Scheme Conversion ==================================== */

interface PlannedScheme { schemeId: string; schemeName: string; plannedUnits: number; convertedUnits: number; pending: number }
interface ConvRowDto { entryId: string; batchId: string; dealerId: string; dealerName: string; schemeId: string; schemeName: string; plannedUnits: number; convertedUnits: number; pending: number; todaysPlan: number | null; achievability: "YES" | "NO" | null; rowStatus: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" }
interface ConvDealerOption { dealerId: string; dealerName: string; schemes: PlannedScheme[] }
interface ConvPayload { section: "SCHEME_CONVERSION"; workDate: string; canEnterAchievability: boolean; availableDealers: ConvDealerOption[]; rows: ConvRowDto[] }
interface ConvEditRow { entryId: string; batchId: string; dealerId: string; dealerName: string; schemeId: string; schemeName: string; plannedUnits: number; pending: number; todaysPlan: string; achievability: "YES" | "NO" | ""; rowStatus: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" | "NEW"; schemeOptions: PlannedScheme[] }

function ConversionSection({ workDate, view, locked }: { workDate: string; view: DailyWorkViewType; locked: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<ConvPayload>({
    queryKey: ["daily-work", "SCHEME_CONVERSION", workDate, view],
    queryFn: () => api.get<ConvPayload>(`/api/daily-work?section=SCHEME_CONVERSION&view=${view}&date=${workDate}`),
  });

  const [rows, setRows] = useState<ConvEditRow[]>([]);
  const [addOpen, setAddOpen] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const hydratedRef = useRef(false);
  const seedHydrationPendingRef = useRef(false);
  useEffect(() => {
    if (!data) return;
    setRows(data.rows.map((r) => ({
      entryId: r.entryId, batchId: r.batchId,
      dealerId: r.dealerId, dealerName: r.dealerName, schemeId: r.schemeId, schemeName: r.schemeName,
      plannedUnits: r.plannedUnits, pending: r.pending, todaysPlan: r.todaysPlan == null ? "" : String(r.todaysPlan),
      achievability: r.achievability ?? "", rowStatus: r.rowStatus, schemeOptions: [],
    })));
    hydratedRef.current = false;
    seedHydrationPendingRef.current = true;
  }, [data]);

  const available = data?.availableDealers ?? [];
  const canEnterAch = data?.canEnterAchievability ?? false;
  const L = {
    dealer: useLabel("col.dealer"), dealers: useLabel("daily_work.count.dealers"), scheme: useLabel("daily_work.col.scheme"),
    planned: useLabel("daily_work.col.planned_scheme_units"), pending: useLabel("col.pending"),
    todaysPlan: useLabel("daily_work.col.todays_plan"), conversion: useLabel("daily_work.col.todays_conversion"),
    yes: useLabel("daily_work.achievability.yes"), no: useLabel("daily_work.achievability.no"),
    addDealer: useLabel("daily_work.action.add_dealer"), saveDraft: useLabel("daily_work.action.save_draft"),
    chooseDealer: useLabel("daily_work.add_dealer.choose"), cancel: useLabel("daily_work.action.cancel"),
    saveActuals: useLabel("daily_work.action.save_actuals"),
    multiple: useLabel("daily_work.combined.multiple"), none: useLabel("daily_work.combined.none"),
    removeRow: useLabel("daily_work.action.remove_row"), saving: useLabel("daily_work.state.saving"),
    selectScheme: useLabel("daily_work.placeholder.select_scheme"),
    selectAchievability: useLabel("daily_work.placeholder.select_achievability"), selectDealer: useLabel("daily_work.placeholder.select_dealer"),
    noPlannedSchemeDealers: useLabel("daily_work.placeholder.no_planned_scheme_dealers"),
    empty: useLabel("daily_work.empty.scheme_conversion"),
    noSubmittedSection: useLabel("daily_work.report.no_submitted_section"),
    taskType: useLabel("daily_work.col.task_type"),
    taskTypeAuto: useLabel("daily_work.task_type.auto"), taskTypeManual: useLabel("daily_work.task_type.manual"), taskTypeCalendar: useLabel("daily_work.task_type.calendar"),
  };

  const showResults = dailyWorkShowsResults(view);
  const reportNoPlan = useReportNoPlan(workDate, view);
  const showTaskType = view === DailyWorkView.PLAN;
  const visibleRows = useMemo(
    () => visibleDailyWorkRows(rows, view, (row) => row.rowStatus !== "DRAFT" && row.rowStatus !== "NEW"),
    [rows, view],
  );

  const combined = useMemo(() => {
    const src: ConversionRow[] = visibleRows.map((r) => ({ schemeId: r.schemeId || null, plannedUnits: r.plannedUnits, pending: r.pending, todaysPlan: numOr0(r.todaysPlan), achievability: r.achievability === "" ? null : r.achievability }));
    return combineConversionRows(src, { dealer: L.dealer, dealers: L.dealers });
  }, [visibleRows, L.dealer, L.dealers]);

  // Scheme Conversion has no Auto Task source, so every row is Manual (derived, not fabricated).
  const taskTypeL: TaskTypeLabels = { auto: L.taskTypeAuto, manual: L.taskTypeManual, none: L.none, calendar: L.taskTypeCalendar };

  const invalidate = () => { qc.invalidateQueries({ queryKey: ["daily-work", "SCHEME_CONVERSION", workDate] }); qc.invalidateQueries({ queryKey: ["daily-work-status", workDate] }); };
  const payloadRows = () => rows.map((r) => ({ dealerId: r.dealerId, schemeId: r.schemeId, todaysPlan: numOr0(r.todaysPlan) }));

  const draftKey = JSON.stringify(payloadRows());
  const autosave = useDailyAutosave(draftKey, view === DailyWorkView.PLAN && !locked, async () => {
    await api.post("/api/daily-work/save", { section: "SCHEME_CONVERSION", workDate, rows: payloadRows() });
    setError(null);
    qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) });
  }, { onConflict: () => { qc.invalidateQueries({ queryKey: ["daily-work", "SCHEME_CONVERSION", workDate] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); } });
  useEffect(() => {
    if (!data || hydratedRef.current) return;
    if (seedHydrationPendingRef.current) { seedHydrationPendingRef.current = false; return; }
    autosave.hydrate(draftKey);
    hydratedRef.current = true;
  }, [data, draftKey, autosave]);
  useRegisterSaveDraft(view === DailyWorkView.PLAN && !locked, { flush: autosave.flush, saving: autosave.saving, failed: autosave.failed, savedAt: autosave.savedAt });
  const achMut = useMutation({
    mutationFn: () => api.post("/api/daily-work/actual", { section: "SCHEME_CONVERSION", workDate, entries: visibleRows.filter((r) => r.achievability !== "").map((r) => ({ entryId: r.entryId, achievability: r.achievability })) }),
    onSuccess: () => { setError(null); invalidate(); }, onError: (e) => setError((e as Error).message),
  });
  const busy = achMut.isPending;

  const update = (i: number, patch: Partial<ConvEditRow>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const updateResult = (entryId: string, patch: Partial<ConvEditRow>) => setRows((rs) => rs.map((r) => (r.entryId === entryId ? { ...r, ...patch } : r)));
  const removeRow = (i: number) => setRows((rs) => rs.filter((_, j) => j !== i));

  // Adding a dealer: CASE 1 (one planned scheme → auto-add that row); CASE 2 (many → add a row per pick via the scheme select).
  const addDealer = (dealerId: string) => {
    const d = available.find((x) => x.dealerId === dealerId);
    if (!d || d.schemes.length === 0) return;
    // Only offer schemes not already added for this dealer in the current editor.
    const usedForDealer = new Set(rows.filter((r) => r.dealerId === d.dealerId).map((r) => r.schemeId));
    const remaining = d.schemes.filter((s) => !usedForDealer.has(s.schemeId));
    if (remaining.length === 0) return;
    const first = remaining[0];
    const preset = remaining.length === 1; // exactly one applicable → preselect it
    setRows((rs) => [...rs, {
      entryId: `new-${crypto.randomUUID()}`, batchId: "",
      dealerId: d.dealerId, dealerName: d.dealerName,
      schemeId: preset ? first.schemeId : "", schemeName: preset ? first.schemeName : "",
      plannedUnits: preset ? first.plannedUnits : 0, pending: preset ? first.pending : 0,
      todaysPlan: "", achievability: "", rowStatus: "NEW", schemeOptions: remaining,
    }]);
  };
  const pickScheme = (i: number, schemeId: string) => {
    setRows((rs) => rs.map((r, j) => {
      if (j !== i) return r;
      const s = r.schemeOptions.find((x) => x.schemeId === schemeId);
      return s ? { ...r, schemeId: s.schemeId, schemeName: s.schemeName, plannedUnits: s.plannedUnits, pending: s.pending, todaysPlan: "" } : { ...r, schemeId: "", plannedUnits: 0, pending: 0 };
    }));
  };
  // Today's Plan options 1..N capped at pending (spec: 1–6, never exceeding Pending).
  const planOptions = (pending: number) => Array.from({ length: Math.min(6, Math.max(0, pending)) }, (_, k) => String(k + 1));

  if (isLoading) return <Skeleton className="h-64 w-full" />;

  return (
    <div className="space-y-4">
      <div className="overflow-auto rounded-lg border bg-background">
        <Table className={cn("table-fixed", showResults ? "min-w-[1024px]" : "min-w-[944px]")}>
          <TableHeader>
            <TableRow>
              <TableHead className="w-52">{L.dealer}</TableHead>
              {showTaskType && <TableHead className="w-32">{L.taskType}</TableHead>}
              <TableHead className="w-56">{L.scheme}</TableHead>
              <TableHead className="w-44 text-right">{L.planned}</TableHead>
              <TableHead className="w-32 text-right">{L.pending}</TableHead>
              <TableHead className="w-36 text-right">{L.todaysPlan}</TableHead>
              {showResults && <TableHead className="w-36">{L.conversion}</TableHead>}
              {view === DailyWorkView.PLAN && <TableHead className="w-16" />}
            </TableRow>
          </TableHeader>
          <TableBody>
            {/* Combined summary — dealer count plus numeric aggregates; dealer-level values stay neutral. */}
            <TableRow className="border-b-2 bg-muted/40 font-semibold">
              <TableCell>{combined.dealerLabel}</TableCell>
              {showTaskType && <TableCell>{L.none}</TableCell>}
              <TableCell>{L.none}</TableCell>
              <TableCell className="text-right tabular-nums">{combined.plannedUnits}</TableCell>
              <TableCell className="text-right tabular-nums">{combined.pending}</TableCell>
              <TableCell className="text-right tabular-nums">{combined.todaysPlan}</TableCell>
              {showResults && <TableCell>{L.none}</TableCell>}
              {view === DailyWorkView.PLAN && <TableCell />}
            </TableRow>

            {visibleRows.length === 0 ? (
              <TableRow><TableCell colSpan={5 + (showResults ? 1 : 0) + (showTaskType ? 1 : 0) + (view === DailyWorkView.PLAN ? 1 : 0)} className="py-8 text-center text-muted-foreground">{showResults ? (reportNoPlan.is("SCHEME_CONVERSION") ? <strong>{reportNoPlan.label}</strong> : L.noSubmittedSection) : L.empty}</TableCell></TableRow>
            ) : visibleRows.map((r, i) => {
              const submitted = r.rowStatus !== "DRAFT" && r.rowStatus !== "NEW";
              return (
                <TableRow data-dealer-id={r.dealerId} key={r.entryId}>
                  <TableCell className="font-medium"><DealerName id={r.dealerId} name={r.dealerName} /></TableCell>
                  {/* Task Type — Scheme Conversion has no Auto Task source, so rows are Manual. */}
                  {showTaskType && <TableCell>{taskTypeText(rowTaskType(false), taskTypeL)}</TableCell>}
                  <TableCell className="p-1">
                    {submitted || r.schemeOptions.length <= 1 ? (
                      <span>{r.schemeName || L.none}</span>
                    ) : (
                      <NativeSelect className="h-8 w-full" placeholder={L.selectScheme} value={r.schemeId} options={r.schemeOptions.map((s) => ({ value: s.schemeId, label: s.schemeName }))} onChange={(e) => pickScheme(i, e.target.value)} />
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.plannedUnits}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.pending}</TableCell>
                  <TableCell className="p-1 text-right">
                    <NativeSelect
                      className="h-8 w-full"
                      disabled={busy || submitted || !r.schemeId || r.pending === 0}
                      placeholder={L.none}
                      value={r.todaysPlan}
                      options={planOptions(r.pending).map((v) => ({ value: v, label: v }))}
                      onChange={(e) => update(i, { todaysPlan: e.target.value })}
                    />
                  </TableCell>
                  {/* Achievability belongs to Daily Report and remains Yes/No, post-submit only. */}
                  {showResults && <TableCell className="p-1">
                    <NativeSelect
                      className="h-8 w-full"
                      disabled={busy || locked}
                      placeholder={L.selectAchievability}
                      value={r.achievability}
                      options={[{ value: "YES", label: L.yes }, { value: "NO", label: L.no }]}
                      onChange={(e) => updateResult(r.entryId, { achievability: e.target.value as ConvEditRow["achievability"] })}
                    />
                  </TableCell>}
                  {view === DailyWorkView.PLAN && <TableCell className="text-right">
                    {!submitted && <Button size="sm" variant="ghost" className="text-destructive" disabled={busy} onClick={() => removeRow(i)} title={L.removeRow} aria-label={L.removeRow}><Trash2 className="h-4 w-4" /></Button>}
                  </TableCell>}
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
        {view === DailyWorkView.PLAN && (
          <div className="border-t p-3">
            <Button variant="outline" size="sm" onClick={() => setAddOpen(true)} disabled={busy || locked}><Plus className="h-4 w-4" /> {L.addDealer}</Button>
          </div>
        )}
      </div>

      {error && <p className="text-sm text-destructive">{error}</p>}

      {view === DailyWorkView.REPORT && canEnterAch && visibleRows.length > 0 ? (
        <div className="flex justify-end">
          <Button onClick={() => { setError(null); achMut.mutate(); }} disabled={busy || locked}>{achMut.isPending ? L.saving : L.saveActuals}</Button>
        </div>
      ) : null}

      {addOpen && (
        <AddDealerDialog
          available={available.map((d) => ({ id: d.dealerId, name: d.dealerName }))}
          labels={{ title: L.addDealer, choose: L.chooseDealer, select: L.selectDealer, noMore: L.noPlannedSchemeDealers, cancel: L.cancel, add: L.addDealer }}
          onAdd={(id) => { addDealer(id); setAddOpen(false); }}
          onClose={() => setAddOpen(false)}
        />
      )}
    </div>
  );
}

/* ==================================== SECTIONS 5 + 6 — Visits + Others ==================================== */

interface SummaryBatch {
  entryId: string; batchId: string; dealerVisits: number; newPartyVisits: number;
  actualDealerVisits: number | null; actualNewPartyVisits: number | null; others: string;
  noPlanSections: string | null; status: string;
  additionalActualDealerVisits?: number | null;
  dealerVisitsDerived?: boolean;
}
type VisitSourceDto = "RELATIONSHIP" | "SALES" | "RECOVERY";
interface VisitRowDto { dealerId: string; dealerName: string; sources: VisitSourceDto[]; purpose: string | null; alreadyPlanned: boolean }
interface RelationshipEdit { dealerId: string; dealerName: string; purpose: string; ownerId?: string }
interface SummaryPayload {
  section: "SUMMARY"; workDate: string; dealerVisits: number; newPartyVisits: number; others: string;
  actualDealerVisits: number | null; actualNewPartyVisits: number | null;
  status: "DRAFT" | "PLAN_SUBMITTED" | "FINALIZED" | "SUBMITTED" | "NEW";
  batches: SummaryBatch[];
  /** Daily Plan: the Dealer Visits table (one row per unique dealer, with every source) and whether the Add dialog offers the Sales Officer filter. */
  visitRows?: VisitRowDto[]; canPickDealerOwner?: boolean;
  reportVisitRows?: (Omit<VisitRowDto, "alreadyPlanned"> & { entryId: string; batchId: string; result: DealerVisitResult | null })[];
}

/**
 * Visits (dealer choices plus New Party counts; numeric legacy totals) + Others share each batch's SUMMARY record.
 * `focus` chooses which fields the toggle shows; frozen batches accumulate in Daily Report.
 */
export function SummarySection({ workDate, focus, view, locked }: { workDate: string; focus: "VISITS" | "OTHERS"; view: DailyWorkViewType; locked: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = useQuery<SummaryPayload>({
    queryKey: ["daily-work", "SUMMARY", workDate, view],
    queryFn: () => api.get<SummaryPayload>(`/api/daily-work?section=SUMMARY&view=${view}&date=${workDate}`),
  });

  const [relRows, setRelRows] = useState<RelationshipEdit[]>([]); // the manually added Relationship visits (the only part of Dealer Visits the officer edits here)
  const [addVisitOpen, setAddVisitOpen] = useState(false);
  const [newPartyVisits, setNewPartyVisits] = useState("");
  const [others, setOthers] = useState("");
  const [visitActuals, setVisitActuals] = useState<Record<string, { dealer: string; newParty: string }>>({});
  const [visitResults, setVisitResults] = useState<Record<string, DealerVisitResult | "">>({});
  const [error, setError] = useState<string | null>(null);
  const hydratedRef = useRef(false);
  const seedHydrationPendingRef = useRef(false);
  const savedRelRef = useRef(""); // the Relationship visits / New Party Visits as last confirmed by the server
  const savedNewPartyRef = useRef("");
  useEffect(() => {
    if (!data) return;
    savedRelRef.current = JSON.stringify((data.visitRows ?? []).filter((v) => v.sources.includes("RELATIONSHIP")).map((v) => ({ dealerId: v.dealerId, purpose: v.purpose ?? "" })));
    savedNewPartyRef.current = data.newPartyVisits ? String(data.newPartyVisits) : "";
    setRelRows((data.visitRows ?? []).filter((v) => v.sources.includes("RELATIONSHIP")).map((v) => ({ dealerId: v.dealerId, dealerName: v.dealerName, purpose: v.purpose ?? "" })));
    setNewPartyVisits(data.newPartyVisits ? String(data.newPartyVisits) : "");
    setOthers(data.others ?? "");
    setVisitActuals(Object.fromEntries(data.batches.map((batch) => [batch.entryId, {
      dealer: (data.reportVisitRows ?? []).some((visit) => visit.entryId === batch.entryId) ? batch.additionalActualDealerVisits == null ? "" : String(batch.additionalActualDealerVisits) : batch.actualDealerVisits == null ? "" : String(batch.actualDealerVisits),
      newParty: batch.actualNewPartyVisits == null ? "" : String(batch.actualNewPartyVisits),
    }])));
    setVisitResults(Object.fromEntries((data.reportVisitRows ?? []).map((visit) => [visit.dealerId, visit.result ?? ""])));
    hydratedRef.current = false;
    seedHydrationPendingRef.current = true;
  }, [data]);
  // Re-baseline autosave when the Visits/Others toggle changes so switching tabs never triggers a spurious save.
  useEffect(() => { hydratedRef.current = false; }, [focus]);

  const L = {
    dealerVisits: useLabel("daily_work.visits.dealer_visits"),
    newPartyVisits: useLabel("daily_work.visits.new_party_visits"),
    others: useLabel("daily_work.section.others"),
    othersPlaceholder: useLabel("daily_work.others.placeholder"),
    visits: useLabel("daily_work.section.visits"),
    batch: useLabel("daily_work.col.batch"),
    plannedDealerVisits: useLabel("daily_work.visits.planned_dealer_visits"),
    plannedNewPartyVisits: useLabel("daily_work.visits.planned_new_party_visits"),
    actualDealerVisits: useLabel("daily_work.visits.actual_dealer_visits"),
    actualNewPartyVisits: useLabel("daily_work.visits.actual_new_party_visits"),
    saveDraft: useLabel("daily_work.action.save_draft"),
    addRelationship: useLabel("daily_work.visits.add_relationship"), dialogTitle: useLabel("daily_work.visits.dialog_title"), chooseDealer: useLabel("daily_work.visits.choose_dealer"),
    selectDealer: useLabel("daily_work.placeholder.select_dealer"), noMoreDealers: useLabel("daily_work.placeholder.no_more_dealers"), cancel: useLabel("daily_work.action.cancel"),
    purposeLabel: useLabel("daily_work.visits.purpose_label"), purposePlaceholder: useLabel("daily_work.visits.purpose_placeholder"), purposeRequired: useLabel("daily_work.visits.purpose_required"),
    colDealer: useLabel("col.dealer"), colTaskType: useLabel("daily_work.col.task_type"), colPurpose: useLabel("daily_work.visits.col.purpose"), colAction: useLabel("daily_work.visits.col.action"),
    typeRelationship: useLabel("daily_work.visits.type.relationship"), typeSales: useLabel("daily_work.section.sales"), typeRecovery: useLabel("daily_work.section.recovery"),
    emptyVisits: useLabel("daily_work.visits.empty"), totalPlanned: useLabel("daily_work.visits.total_planned"), linkedHint: useLabel("daily_work.visits.linked_hint"),
    alreadyPlanned: useLabel("daily_work.visits.already_planned"), removeVisit: useLabel("daily_work.visits.remove"),
    saveActuals: useLabel("daily_work.action.save_actuals"),
    saving: useLabel("daily_work.state.saving"),
    noSubmittedSection: useLabel("daily_work.report.no_submitted_section"),
    enterVisits: useLabel("daily_work.validation.enter_visit_actuals"),
    visitResult: useLabel("daily_work.visits.result"), visitResultPlaceholder: useLabel("daily_work.visits.result_placeholder"),
    visited: useLabel("daily_work.visits.visited"), notVisited: useLabel("daily_work.visits.not_visited"), additionalActual: useLabel("daily_work.visits.additional_actual"),
  };
  const noPlanLabel = useLabel("daily_work.action.no_plan");

  // Save only the focused tab's fields: VISITS writes the visit columns (so an explicit 0 becomes real data),
  // OTHERS writes only the note — so an Others-only save never marks the Visits section "filled".
  const body = () => ({ section: "SUMMARY", workDate, focus, newPartyVisits: numOr0(newPartyVisits), others }); // Dealer Visits is derived on the server from the dealer rows
  const relationshipBody = () => ({ section: "RELATIONSHIP", workDate, rows: relRows.map((r) => ({ dealerId: r.dealerId, purpose: r.purpose, ...(r.ownerId ? { ownerId: r.ownerId } : {}) })) });
  // Autosave only the currently-focused fields (Visits columns OR the Others note), so an Others edit never
  // marks Visits "filled" and vice-versa. Baseline is re-hydrated on focus/data change (see effects above).
  const reportVisitBatches = (data?.batches ?? []).filter((batch) => {
    const noPlan = new Set((batch.noPlanSections ?? "").split(",").filter(Boolean));
    return !noPlan.has("VISITS");
  });
  // Dealer results save progressively (including cleared choices), independently of New Party Visits.
  // Legacy count-only batches keep their numeric actual; the server derives totals for identified dealers.
  const isReport = view === DailyWorkView.REPORT;
  const reportVisitRows = data?.reportVisitRows ?? [];
  const visitEntries = () => reportVisitBatches.map((batch) => {
    const actual = visitActuals[batch.entryId];
    const dealers = reportVisitRows.filter((visit) => visit.entryId === batch.entryId);
    const dealerActual = actual?.dealer ? numOr0(actual.dealer) : null;
    return {
      entryId: batch.entryId, actualNewPartyVisits: actual?.newParty ? numOr0(actual.newParty) : null,
      ...(dealers.length > 0 ? {
        dealerVisitResults: dealers.map((visit) => ({ dealerId: visit.dealerId, result: visitResults[visit.dealerId] || null })),
        ...(batch.dealerVisits > dealers.length ? { additionalDealerVisits: dealerActual } : {}),
      } : { actualDealerVisits: batch.dealerVisitsDerived && batch.dealerVisits === 0 ? 0 : dealerActual }),
    };
  });
  // Plan: autosave only the currently-focused fields (Visits columns OR the Others note), so an Others edit never
  // marks Visits "filled" and vice-versa. Baseline is re-hydrated on focus/data change (see effects above).
  // Report: Visits actuals only (Others is read-only in the report).
  const reportEditable = isReport && focus === "VISITS" && reportVisitBatches.length > 0;
  const autosaveEnabled = isReport ? reportEditable && !locked : view === DailyWorkView.PLAN && !locked;
  const draftKey = isReport ? `R|${JSON.stringify(visitEntries())}` : focus === "VISITS" ? `V|${newPartyVisits}|${JSON.stringify(relationshipBody().rows)}` : `O|${others}`;
  const autosave = useDailyAutosave(draftKey, autosaveEnabled, async () => {
    if (isReport) { const entries = visitEntries(); if (entries.length > 0) refreshAfterReportSave(qc, workDate, await api.post<{ report?: ReportCompletionDto }>("/api/daily-work/actual", { section: "VISITS", workDate, entries })); }
    else {
      // Relationship visits first (they decide the derived Dealer Visits count), then the summary row; both are atomic and idempotent, so a retry can never duplicate a visit.
      // Only what changed since the last confirmed save is sent: each request takes the day lock, so an unchanged part is never posted again.
      if (focus === "VISITS") {
        const rel = JSON.stringify(relationshipBody().rows);
        if (rel !== savedRelRef.current) { await api.post("/api/daily-work/save", relationshipBody()); savedRelRef.current = rel; }
        if (newPartyVisits !== savedNewPartyRef.current) { await api.post("/api/daily-work/save", body()); savedNewPartyRef.current = newPartyVisits; }
      } else await api.post("/api/daily-work/save", body());
    }
    setError(null);
    if (!isReport) qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); // a report save already updated the status from its response
  }, { onConflict: () => { qc.invalidateQueries({ queryKey: ["daily-work", "SUMMARY", workDate] }); qc.invalidateQueries({ queryKey: STATUS_KEY(workDate) }); } });
  useEffect(() => {
    if (!data || hydratedRef.current) return;
    if (seedHydrationPendingRef.current) { seedHydrationPendingRef.current = false; return; }
    autosave.hydrate(draftKey);
    hydratedRef.current = true;
  }, [data, draftKey, autosave]);
  useRegisterSaveDraft(autosaveEnabled, { flush: autosave.flush, saving: autosave.saving, failed: autosave.failed, savedAt: autosave.savedAt });
  const busy = false; // autosave never disables the inputs mid-edit
  // Whole-number-only inputs: block decimals/negatives at the field, backed by server validation.
  const onNumber = (set: (s: string) => void) => (e: React.ChangeEvent<HTMLInputElement>) => { const v = e.target.value; if (v === "" || /^\d+$/.test(v)) set(v); };

  // Dealer Visits table: one row per unique dealer — Sales / Recovery Visit follow-ups (from the server) plus the locally edited Relationship visits.
  const sourceText = (x: VisitSourceDto) => (x === "RELATIONSHIP" ? L.typeRelationship : x === "SALES" ? L.typeSales : L.typeRecovery);
  const visitTable = (() => {
    const map = new Map<string, { dealerId: string; dealerName: string; sources: Set<VisitSourceDto>; purpose: string | null; alreadyPlanned: boolean }>();
    for (const v of data?.visitRows ?? []) {
      const others = v.sources.filter((x) => x !== "RELATIONSHIP");
      if (others.length) map.set(v.dealerId, { dealerId: v.dealerId, dealerName: v.dealerName, sources: new Set(others), purpose: null, alreadyPlanned: v.alreadyPlanned });
    }
    for (const r of relRows) {
      const e = map.get(r.dealerId) ?? { dealerId: r.dealerId, dealerName: r.dealerName, sources: new Set<VisitSourceDto>(), purpose: null, alreadyPlanned: (data?.visitRows ?? []).find((v) => v.dealerId === r.dealerId)?.alreadyPlanned ?? false };
      e.sources.add("RELATIONSHIP"); e.purpose = r.purpose; map.set(r.dealerId, e);
    }
    const ORDER: VisitSourceDto[] = ["RELATIONSHIP", "SALES", "RECOVERY"];
    return [...map.values()].sort((a, b) => a.dealerName.localeCompare(b.dealerName) || a.dealerId.localeCompare(b.dealerId)).map((v) => ({ ...v, sources: ORDER.filter((x) => v.sources.has(x)) }));
  })();
  const plannedDealerVisitCount = visitTable.filter((v) => !v.alreadyPlanned).length; // a derived count of unique dealer rows, never an independent number
  const ownerPicker = !!data?.canPickDealerOwner;
  const soChoices = useQuery<DealerChoicesResponse>({
    queryKey: ["dealer-choices", "VISITS", "self"], enabled: addVisitOpen && !ownerPicker,
    queryFn: () => api.get<DealerChoicesResponse>("/api/daily-work/dealer-choices?section=VISITS"), gcTime: 0, retry: false,
  });

  if (isLoading) return <Skeleton className="h-48 w-full" />;

  if (view === DailyWorkView.REPORT && (data?.batches.length ?? 0) === 0) {
    return <div className="rounded-lg border bg-muted/30 px-4 py-8 text-center text-sm text-muted-foreground">{L.noSubmittedSection}</div>;
  }

  return (
    <div className="space-y-5">
      {focus === "VISITS" && view === DailyWorkView.PLAN ? (
        <div className="rounded-lg border bg-background p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{L.visits}</h2>
          <div className="space-y-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="text-sm"><span className="text-muted-foreground">{L.totalPlanned}: </span><span className="font-semibold tabular-nums" data-testid="planned-dealer-visits">{plannedDealerVisitCount}</span></div>
                <Button size="sm" variant="outline" disabled={busy || locked} onClick={() => setAddVisitOpen(true)}>{L.addRelationship}</Button>
              </div>
              <div className="overflow-auto rounded-md border">
                <Table data-testid="dealer-visits-table">
                  <TableHeader><TableRow>
                    <TableHead>{L.colDealer}</TableHead><TableHead>{L.colTaskType}</TableHead><TableHead>{L.colPurpose}</TableHead><TableHead className="w-16 text-right">{L.colAction}</TableHead>
                  </TableRow></TableHeader>
                  <TableBody>
                    {visitTable.length === 0 ? (
                      <TableRow><TableCell colSpan={4} className="py-6 text-center text-muted-foreground">{L.emptyVisits}</TableCell></TableRow>
                    ) : visitTable.map((v) => (
                      <TableRow key={v.dealerId} data-dealer-id={v.dealerId}>
                        <TableCell className="font-medium"><DealerName id={v.dealerId} name={v.dealerName} /></TableCell>
                        <TableCell data-testid="visit-task-type">{v.sources.map(sourceText).join(", ")}{v.alreadyPlanned && <div className="text-[11px] text-muted-foreground">{L.alreadyPlanned}</div>}</TableCell>
                        <TableCell className="whitespace-pre-wrap break-words" data-testid="visit-purpose-cell">{v.purpose ?? <span className="text-muted-foreground">—</span>}</TableCell>
                        <TableCell className="text-right">
                          {v.sources.includes("RELATIONSHIP") ? (
                            <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={L.removeVisit} title={L.removeVisit} disabled={busy || locked} onClick={() => setRelRows((rs) => rs.filter((r) => r.dealerId !== v.dealerId))}><Trash2 className="h-4 w-4" /></Button>
                          ) : <span className="text-xs text-muted-foreground" title={L.linkedHint}>—</span>}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            </div>
            <div className="space-y-1.5 sm:max-w-xs">
              <Label>{L.newPartyVisits}</Label>
              <Input type="number" min={0} step={1} inputMode="numeric" className="w-full" placeholder="0" value={newPartyVisits} disabled={busy || locked} onChange={onNumber(setNewPartyVisits)} />
            </div>
          </div>
          {addVisitOpen && (
            <AddDealerDialog
              available={(soChoices.data?.dealers ?? []).filter((d) => !visitTable.some((v) => v.dealerId === d.id)).map((d) => ({ id: d.id, name: d.name }))}
              owner={ownerPicker ? { section: "VISITS", taken: new Set(visitTable.map((v) => v.dealerId)) } : undefined}
              labels={{ title: L.dialogTitle, choose: L.chooseDealer, select: L.selectDealer, noMore: L.noMoreDealers, cancel: L.cancel, add: L.addRelationship }}
              purpose={{ label: L.purposeLabel, placeholder: L.purposePlaceholder, required: L.purposeRequired }}
              onAdd={(id, picked, extras) => {
                const name = picked?.dealer.name ?? soChoices.data?.dealers.find((d) => d.id === id)?.name ?? "—";
                const purposeText = (extras?.purpose ?? "").trim();
                if (!purposeText) return; // the dialog never offers an empty purpose; the server refuses it as well
                setRelRows((rs) => (rs.some((r) => r.dealerId === id) ? rs : [...rs, { dealerId: id, dealerName: name, purpose: purposeText, ...(picked?.ownerId ? { ownerId: picked.ownerId } : {}) }]));
                setAddVisitOpen(false);
              }}
              onClose={() => setAddVisitOpen(false)}
            />
          )}
        </div>
      ) : focus === "VISITS" ? (
        <div className="space-y-4">
          {reportVisitRows.length > 0 && <div className="overflow-x-auto rounded-lg border bg-background">
            <Table data-testid="report-dealer-visits">
              <TableHeader><TableRow>
                <TableHead>{L.colDealer}</TableHead><TableHead>{L.colTaskType}</TableHead><TableHead>{L.colPurpose}</TableHead><TableHead>{L.visitResult}</TableHead>
              </TableRow></TableHeader>
              <TableBody>{reportVisitRows.map((visit) => <TableRow key={visit.dealerId} data-dealer-id={visit.dealerId}>
                <TableCell className="font-medium"><DealerName id={visit.dealerId} name={visit.dealerName} /></TableCell>
                <TableCell>{visit.sources.map(sourceText).join(", ")}</TableCell>
                <TableCell className="whitespace-pre-wrap break-words">{visit.purpose || "—"}</TableCell>
                <TableCell><NativeSelect aria-label={`${L.visitResult}: ${visit.dealerName}`} className="w-44" required value={visitResults[visit.dealerId] ?? ""} disabled={busy || locked}
                  options={[{ value: "", label: L.visitResultPlaceholder }, { value: "VISITED", label: L.visited }, { value: "NOT_VISITED", label: L.notVisited }]}
                  onChange={(event) => setVisitResults((current) => ({ ...current, [visit.dealerId]: event.target.value as DealerVisitResult | "" }))} /></TableCell>
              </TableRow>)}</TableBody>
            </Table>
          </div>}
          <div className="overflow-x-auto rounded-lg border bg-background">
            <Table>
              <TableHeader><TableRow>
                <TableHead>{L.batch}</TableHead>
                <TableHead className="text-right">{L.plannedDealerVisits}</TableHead>
                <TableHead className="text-right">{L.plannedNewPartyVisits}</TableHead>
                <TableHead>{L.actualDealerVisits}</TableHead>
                <TableHead>{L.actualNewPartyVisits}</TableHead>
              </TableRow></TableHeader>
              <TableBody>
                {reportVisitBatches.length === 0 ? (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">{sectionSavedAsNoPlan(data?.batches, "VISITS") ? <strong>{noPlanLabel}</strong> : L.noSubmittedSection}</TableCell></TableRow>
                ) : reportVisitBatches.map((batch, index) => {
                  const dealers = reportVisitRows.filter((visit) => visit.entryId === batch.entryId);
                  const additional = Math.max(0, batch.dealerVisits - dealers.length);
                  const derivedEmpty = !!batch.dealerVisitsDerived && batch.dealerVisits === 0;
                  const allChosen = dealers.every((visit) => !!visitResults[visit.dealerId]);
                  const visitedCount = dealers.filter((visit) => visitResults[visit.dealerId] === "VISITED").length;
                  const actual = visitActuals[batch.entryId];
                  return <TableRow key={batch.entryId}>
                    <TableCell className="font-medium">{index + 1}</TableCell>
                    <TableCell className="text-right tabular-nums">{batch.dealerVisits}</TableCell>
                    <TableCell className="text-right tabular-nums">{batch.newPartyVisits}</TableCell>
                    <TableCell>
                      {dealers.length > 0 && <span className="tabular-nums" data-testid="derived-visited-count">{allChosen && (additional === 0 || actual?.dealer !== "" && actual?.dealer != null) ? visitedCount + (additional > 0 ? numOr0(actual?.dealer ?? "") : 0) : "—"}</span>}
                      {derivedEmpty && <span className="tabular-nums">0</span>}
                      {!derivedEmpty && (dealers.length === 0 || additional > 0) && <div className="space-y-1">
                        {dealers.length > 0 && <Label className="text-xs">{L.additionalActual}</Label>}
                        <Input aria-label={dealers.length > 0 ? L.additionalActual : L.actualDealerVisits} type="number" min={0} step={1} inputMode="numeric" className="w-28" placeholder="0" value={actual?.dealer ?? ""} disabled={busy || locked} onChange={(event) => onNumber((value) => setVisitActuals((current) => ({ ...current, [batch.entryId]: { dealer: value, newParty: current[batch.entryId]?.newParty ?? "" } })))(event)} />
                      </div>}
                    </TableCell>
                    <TableCell>
                      <Input aria-label={L.actualNewPartyVisits} type="number" min={0} step={1} inputMode="numeric" className="w-28" placeholder="0" value={actual?.newParty ?? ""} disabled={busy || locked} onChange={(event) => onNumber((value) => setVisitActuals((current) => ({ ...current, [batch.entryId]: { dealer: current[batch.entryId]?.dealer ?? "", newParty: value } })))(event)} />
                    </TableCell>
                  </TableRow>;
                })}
              </TableBody>
            </Table>
          </div>
        </div>
      ) : (
        <div className="rounded-lg border bg-background p-4">
          <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{L.others}</h2>
          <Textarea rows={5} maxLength={5000} placeholder={L.othersPlaceholder} value={others} disabled={busy || locked || view === DailyWorkView.REPORT} onChange={(e) => setOthers(e.target.value)} />
        </div>
      )}

      {error && <p className="text-sm text-destructive">{error}</p>}

      {/* Save Draft + save status live in the Plan Type toolbar. */}
    </div>
  );
}

/* ==================================== CN follow-up tasks (Recovery) ==================================== */

/**
 * Compact CN Working table. The existing task API returns every active task, including future-dated rows;
 * changing the date moves the same task through the existing endpoint and never duplicates it.
 */
function CnTasksPanel({ onChanged }: { onChanged: () => void }) {
  const qc = useQueryClient();
  const { data: tasks } = useQuery<CnTask[]>({ queryKey: ["cn-tasks-pending"], queryFn: () => api.get<CnTask[]>("/api/cn-requests/tasks") });
  const [detailRequestId, setDetailRequestId] = useState<string | null>(null);
  const L = {
    dealer: useLabel("cn_requests.task.dealer"),
    taskDate: useLabel("cn_requests.task.task_date"),
    amount: useLabel("cn_requests.task.amount"),
    taskType: useLabel("daily_work.col.task_type"),
    planType: useLabel("daily_work.col.plan_type"),
    selectTaskDate: useLabel("daily_work.col.select_task_date"),
    cnRequest: useLabel("cn_requests.detail.title"),
    recovery: useLabel("daily_work.section.recovery"),
    rescheduleType: useLabel("cn_requests.task.reschedule_type"),
    nextWorkingDay: useLabel("cn_requests.task.next_working_day"),
    rescheduled: useLabel("cn_requests.task.rescheduled"),
    action: useLabel("cn_requests.col.action"),
    cnWorking: useLabel("cn_requests.acceptance.cn_working"),
    viewDetails: useLabel("cn_requests.action.view_details"),
    noActive: useLabel("cn_requests.task.no_active"),
    sundayInvalid: useLabel("cn_requests.validation.task_date_sunday"),
  };
  const scheduleMut = useMutation({
    mutationFn: (v: { id: string; taskId: string | null; taskDate: string }) => api.post(`/api/cn-requests/${v.id}/task-date`, { taskId: v.taskId ?? undefined, taskDate: v.taskDate }),
    onSuccess: () => { qc.invalidateQueries({ queryKey: ["cn-tasks-pending"] }); onChanged(); },
    onError: (e) => alert((e as Error).message),
  });
  const busy = scheduleMut.isPending;
  const today = currentBusinessDate();
  const isExpired = (task: CnTask) => task.expiryDate != null && today > task.expiryDate;
  const activeTasks = tasks ?? [];
  const taskKey = (task: CnTask) => task.taskId ?? task.cnRequestId;
  return (
    <div className="space-y-3">
      <div className="overflow-x-auto rounded-lg border bg-background">
        <Table className="min-w-[944px] table-fixed">
          <TableHeader><TableRow>
            <TableHead className="w-56">{L.dealer}</TableHead>
            <TableHead className="w-32 text-right">{L.amount}</TableHead>
            <TableHead className="w-36">{L.taskType}</TableHead>
            <TableHead className="w-36">{L.planType}</TableHead>
            <TableHead className="w-52">{L.selectTaskDate}</TableHead>
            <TableHead className="w-16 text-right">{L.action}</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {activeTasks.length === 0 ? <TableRow><TableCell colSpan={6} className="py-6 text-center text-muted-foreground">{L.noActive}</TableCell></TableRow> : activeTasks.map((task) => (
              <TableRow data-dealer-id={task.dealerId} key={taskKey(task)}>
                <TableCell className="font-medium"><DealerName id={task.dealerId} name={task.partyName} /></TableCell>
                <TableCell className="text-right tabular-nums">{task.recoveryAmount == null ? "—" : money(task.recoveryAmount)}</TableCell>
                <TableCell>{task.taskType === "CN_REQUEST" ? L.cnRequest : task.taskType}</TableCell>
                <TableCell>{task.planType === "RECOVERY" ? L.recovery : task.planType}</TableCell>
                <TableCell>
                  <DateInputDMY
                    aria-label={`${L.taskDate} — ${task.partyName}`}
                    className="w-40"
                    min={task.acceptanceDate ?? undefined}
                    max={task.expiryDate ?? undefined}
                    value={task.taskDate ?? ""}
                    disabled={busy || isExpired(task)}
                    onChange={(taskDate) => {
                      if (!taskDate) return;
                      if (isCnSundayDateKey(taskDate)) {
                        alert(L.sundayInvalid); // the field keeps showing the saved date (its value is controlled)
                        return;
                      }
                      if (taskDate !== task.taskDate) scheduleMut.mutate({ id: task.cnRequestId, taskId: task.taskId, taskDate });
                    }}
                  />
                </TableCell>
                <TableCell className="text-right">
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" title={L.action}><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onSelect={() => window.open(`/api/cn-requests/${task.cnRequestId}/working`, "_blank", "noopener,noreferrer")}><FileText className="h-4 w-4" /> {L.cnWorking}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => setDetailRequestId(task.cnRequestId)}><Eye className="h-4 w-4" /> {L.viewDetails}</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {detailRequestId && <CnRequestDetailDialog requestId={detailRequestId} onClose={() => setDetailRequestId(null)} />}
    </div>
  );
}
