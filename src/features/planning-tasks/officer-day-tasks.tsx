"use client";

import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Ban } from "lucide-react";
import { api, ApiRequestError } from "@/lib/api-client";
import { formatDMY } from "@/lib/date-format";
import { sectionSavedAsNoPlan } from "@/lib/daily-work";
import { cn, formatSchemeCurrency as formatCurrency } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useLabels } from "@/features/party-planning/party-labels";
import { TaskInfoButton } from "@/features/tasks/task-info-button";
import { AppointmentSection, DealerSection, OthersSection, VisitsSection } from "@/features/daily-work/team-performance-page";
import type { OfficerOpenTask } from "./manual-tasks.server";
import { DAY_SECTIONS, planRows, type DaySection, type OfficerDay, type PlanRow } from "./officer-day-rows";

const REPORT_SECTIONS: readonly DaySection[] = ["SALES", "RECOVERY", "APPOINTMENT", "VISITS", "OTHERS"];

const LABELS = {
  view: "task_mgmt.manual.day_view", plan: "daily_work.view.plan", report: "daily_work.view.report",
  SALES: "daily_work.section.sales", RECOVERY: "daily_work.section.recovery", APPOINTMENT: "daily_work.section.appointment", VISITS: "daily_work.section.visits", OTHERS: "daily_work.section.others", PLANNING: "daily_work.section.planning",
  dealer: "col.dealer", taskType: "daily_work.col.task_type", todaysPlan: "daily_work.col.todays_plan", paymentMode: "daily_work.col.payment_mode", market: "daily_work.col.market",
  dealerName: "calendar.dealer_name", dealerVisits: "calendar.dealer_visits", newPartyVisits: "calendar.new_party_visits", details: "task_mgmt.field.details", planningTask: "task_mgmt.calendar.planning_task",
  createdBy: "task_mgmt.manual.col.created_by", action: "task_mgmt.manual.col.action", empty: "task_mgmt.manual.open_empty", overdue: "task_mgmt.status.overdue",
  cancel: "task_mgmt.manual.cancel", billingKeeps: "task_mgmt.manual.billing_keeps", inPlan: "task_mgmt.manual.in_plan", planNote: "task_mgmt.manual.plan_note", noPlanYet: "task_mgmt.manual.no_plan_yet",
  otherDates: "task_mgmt.manual.other_dates", reportPending: "daily_work.review.report_not_submitted", noReport: "task_mgmt.manual.no_report", reportFailed: "task_mgmt.manual.report_failed",
  auto: "daily_work.task_type.auto", manual: "daily_work.task_type.manual", calendar: "daily_work.task_type.calendar", billing: "daily_work.task_type.billing_exception",
  kindPLANNING: "task_mgmt.calendar.planning_task", kindBILLING: "daily_work.task_type.billing_exception", kindMANUAL: "task_mgmt.manual.kind_manual",
  pmCHEQUE: "daily_work.payment_mode.cheque", pmUPI: "daily_work.payment_mode.upi", pmNEFT_RTGS: "daily_work.payment_mode.neft_rtgs", pmCASH: "daily_work.payment_mode.cash",
} as const;
type Labels = Record<keyof typeof LABELS, string>;

/**
 * Manual Tasks → the selected officer's work on ONE date, laid out like their Daily Work, with a Daily Plan | Daily Report flip.
 *  • Daily Plan: per section, the rows of the Daily Plan the officer submitted for that date (read-only) plus every open task of that date that is not in it yet —
 *    those keep their Cancel action (Billing tasks keep their own workflow). A date with no submitted plan lists its open tasks only.
 *  • Daily Report: per section, what was planned against what was reported (the same tables as Performance → View), once the Daily Report is submitted.
 * Open tasks on other dates (overdue ones especially) stay one click away.
 */
export function OfficerDayTasks({ officerId, tasks, day, onPickDate, onCancel }: {
  officerId: string; tasks: OfficerOpenTask[]; day: string; onPickDate: (d: string) => void; onCancel: (t: OfficerOpenTask) => void;
}) {
  const L = useLabels(LABELS) as Labels;
  const [mode, setMode] = useState<"plan" | "report">("plan");
  const [picked, setPicked] = useState<DaySection | null>(null);
  // 409 = nothing submitted for that date: not an error, just no plan / report yet.
  const dayQuery = useQuery<OfficerDay | null>({
    queryKey: ["auto-tasks", "manual", "day", officerId, day], retry: false,
    queryFn: async () => {
      try { return await api.get<OfficerDay>(`/api/daily-work/review?officerId=${encodeURIComponent(officerId)}&date=${day}`); }
      catch (e) { if (e instanceof ApiRequestError && e.status === 409) return null; throw e; }
    },
  });
  const planDay = dayQuery.data ?? null;
  const onDay = useMemo(() => tasks.filter((t) => t.date === day), [tasks, day]);
  const rows = useMemo(() => planRows(onDay, planDay, { billing: L.billing, auto: L.auto, calendar: L.calendar, manual: L.manual, kind: { PLANNING: L.kindPLANNING, BILLING: L.kindBILLING, MANUAL: L.kindMANUAL } }), [onDay, planDay, L]);
  const otherDates = useMemo(() => {
    const counts = new Map<string, { n: number; overdue: boolean }>();
    for (const t of tasks) if (t.date !== day) { const c = counts.get(t.date) ?? { n: 0, overdue: false }; c.n++; c.overdue ||= t.overdue; counts.set(t.date, c); }
    return [...counts.entries()].sort(([a], [b]) => a.localeCompare(b));
  }, [tasks, day]);

  const sections = mode === "plan" ? DAY_SECTIONS : REPORT_SECTIONS;
  const section = picked && sections.includes(picked) ? picked : sections.find((s) => rows[s].length > 0) ?? "SALES";
  const pick = (s: DaySection) => setPicked(s);
  const flip = (m: "plan" | "report") => { setMode(m); };

  return (
    <div className="space-y-3" data-open-day={day} data-day-mode={mode}>
      <div className="flex flex-wrap items-center gap-3">
        <div className="inline-flex rounded-md border bg-background p-0.5 text-sm" role="group" aria-label={L.view}>
          {(["plan", "report"] as const).map((m) => (
            <button key={m} type="button" aria-pressed={mode === m} data-day-flip={m} onClick={() => flip(m)}
              className={cn("rounded px-4 py-1.5 font-medium", mode === m ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{m === "plan" ? L.plan : L.report}</button>
          ))}
        </div>
        <div className="inline-flex flex-wrap rounded-md border bg-background p-0.5 text-sm" role="group" aria-label={mode === "plan" ? L.plan : L.report}>
          {sections.map((s) => {
            const n = mode === "plan" ? rows[s].length : 0;
            return (
              <button key={s} type="button" aria-pressed={section === s} data-open-section={s} onClick={() => pick(s)}
                className={cn("rounded px-3 py-1.5 font-medium", section === s ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
                {L[s]}{n > 0 && <span className={cn("ml-1.5 rounded-full px-1.5 text-xs font-semibold", section === s ? "bg-primary-foreground/20" : "bg-muted")}>{n}</span>}
              </button>
            );
          })}
        </div>
      </div>

      {dayQuery.isLoading ? <Skeleton className="h-32 w-full" /> : mode === "plan" ? (
        <>
          <p className="text-xs text-muted-foreground" data-plan-state={planDay ? "submitted" : "none"}>{planDay ? L.planNote : L.noPlanYet}</p>
          <PlanTable section={section} rows={rows[section]} labels={L} onCancel={onCancel} />
        </>
      ) : dayQuery.isError ? <p className="text-sm text-destructive">{L.reportFailed}</p>
        : !planDay ? <Notice text={L.noReport} />
          : !planDay.reportSubmitted ? <Notice text={L.reportPending} />
            : <ReportSection section={section} day={planDay} labels={L} />}

      {otherDates.length > 0 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs" data-other-dates>
          <span className="text-muted-foreground">{L.otherDates}</span>
          {otherDates.map(([d, c]) => (
            <button key={d} type="button" onClick={() => { onPickDate(d); setPicked(null); }}
              className={cn("rounded-full border px-2 py-0.5 tabular-nums hover:bg-accent", c.overdue && "border-warning/60 text-warning")}>
              {formatDMY(d)} ({c.n})
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function Notice({ text }: { text: string }) {
  return <p className="rounded-lg border bg-muted/30 px-4 py-6 text-center text-sm text-muted-foreground" data-day-notice>{text}</p>;
}

function PlanTable({ section, rows, labels: L, onCancel }: { section: DaySection; rows: PlanRow[]; labels: Labels; onCancel: (t: OfficerOpenTask) => void }) {
  const money = (n: number | null | undefined) => (n != null ? formatCurrency(n) : "—");
  const info = (r: PlanRow) => r.task && section !== "OTHERS" ? <TaskInfoButton className="ml-1 align-middle" details={r.task.details} /> : null;
  const cols: { head: string; cell: (r: PlanRow) => React.ReactNode; className?: string }[] =
    section === "SALES" || section === "RECOVERY" ? [
      { head: L.dealer, cell: (r) => <>{r.first}{info(r)}</> },
      { head: L.taskType, cell: (r) => r.taskType ?? "—" },
      { head: L.todaysPlan, cell: (r) => money(r.amount), className: "text-right tabular-nums" },
      ...(section === "RECOVERY" ? [{ head: L.paymentMode, cell: (r: PlanRow) => (r.paymentMode ? L[`pm${r.paymentMode}` as keyof Labels] ?? r.paymentMode : "—") }] : []),
    ] : section === "APPOINTMENT" ? [
      { head: L.dealerName, cell: (r) => <>{r.first}{info(r)}</> },
      { head: L.market, cell: (r) => r.market || "—" },
    ] : section === "VISITS" ? [
      { head: L.dealerVisits, cell: (r) => <>{r.dealerVisits ?? 0}{info(r)}</>, className: "tabular-nums" },
      { head: L.newPartyVisits, cell: (r) => r.newPartyVisits ?? 0, className: "tabular-nums" },
    ] : section === "OTHERS" ? [
      { head: L.details, cell: (r) => <span className="whitespace-pre-line">{r.text ?? "—"}</span> },
    ] : [
      { head: L.planningTask, cell: (r) => r.first },
    ];
  const action = (r: PlanRow) => !r.task ? <span className="text-xs text-muted-foreground" data-in-plan>{L.inPlan}</span>
    : r.task.kind === "BILLING" ? <span className="inline-block max-w-[10rem] text-xs text-muted-foreground">{L.billingKeeps}</span>
      : r.task.cancellable ? <Button size="sm" variant="outline" className="text-destructive" onClick={() => onCancel(r.task!)}><Ban className="h-4 w-4" /> {L.cancel}</Button> : null;
  return (
    <div className="overflow-x-auto">
      <Table numbered className="min-w-[560px]">
        <TableHeader><TableRow>
          {cols.map((c) => <TableHead key={c.head} className={c.className}>{c.head}</TableHead>)}
          <TableHead>{L.createdBy}</TableHead>
          <TableHead className="sticky right-0 w-40 bg-muted text-right">{L.action}</TableHead>
        </TableRow></TableHeader>
        <TableBody>
          {rows.length === 0 ? (
            <TableRow><TableCell colSpan={cols.length + 3} className="py-6 text-center text-muted-foreground">{L.empty}</TableCell></TableRow>
          ) : rows.map((r) => (
            <TableRow key={r.key} data-open-task={r.task?.kind ?? "PLAN"}>
              {cols.map((c, i) => <TableCell key={c.head} className={cn(c.className, i === 0 && "font-medium")}>{c.cell(r)}{i === 0 && r.overdue && <Badge variant="warning" className="ml-2">{L.overdue}</Badge>}</TableCell>)}
              <TableCell>{r.createdBy ?? "—"}</TableCell>
              <TableCell className="sticky right-0 bg-background text-right shadow-[-6px_0_6px_-6px_rgba(0,0,0,0.25)]">{action(r)}</TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  );
}

/** Daily Report: the section's planned values against what was reported — the same tables as Performance → View. */
function ReportSection({ section, day, labels: L }: { section: DaySection; day: OfficerDay; labels: Labels }) {
  const noPlan = (s: string) => sectionSavedAsNoPlan(day.summary.batches, s);
  if (section === "SALES") return <DealerSection title={L.SALES} noPlan={noPlan("SALES")} rows={day.sales.dealers} autoEntryIds={day.sales.autoTaskEntryIds} calendarEntryIds={day.sales.calendarEntryIds} />;
  if (section === "RECOVERY") return <DealerSection title={L.RECOVERY} noPlan={noPlan("RECOVERY")} rows={day.recovery.dealers} autoEntryIds={day.recovery.autoTaskEntryIds} calendarEntryIds={day.recovery.calendarEntryIds} recovery />;
  if (section === "APPOINTMENT") return <AppointmentSection title={L.APPOINTMENT} noPlan={noPlan("APPOINTMENT")} rows={day.appointment.rows} />;
  if (section === "VISITS") return <VisitsSection title={L.VISITS} noPlan={noPlan("VISITS")} summary={day.summary} />;
  return <OthersSection title={L.OTHERS} noPlan={noPlan("OTHERS")} text={day.summary.others} />;
}
