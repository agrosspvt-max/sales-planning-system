"use client";

import { useViewState } from "@/features/navigation/history";
import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, MoreVertical, Save, Send } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { PageHeader } from "@/components/layout/page-header";
import { L, useLabel } from "@/features/labels/label-ui";
import { useLabels } from "@/features/party-planning/party-labels";
import { ManualTasksTab } from "./manual-tasks-tab";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import { SearchableMultiSelect } from "@/components/ui/searchable-multi-select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { scheduleRules, type AutomaticRun, type AutomaticSchedule } from "./automatic-schedule";
import { DailyTaskLimits } from "./daily-task-limits";
import type { AutoTaskBoard, AutoTaskBoardRow, SendResult } from "./service.server";
import { LIMIT_BOUNDS, PENDING_STATUS_LABEL, PLAN_TYPE_LABEL, formatDmy, type PendingStatus, type PlanType } from "./planning-tasks";

const BOARD_KEY = ["auto-tasks", "planning"] as const;
const rowKey = (r: { officerId: string; planKey: string }) => `${r.officerId}|${r.planKey}`;
const STATUS_TONE: Record<PendingStatus, "muted" | "warning" | "destructive"> = { NOT_CREATED: "muted", DRAFT: "warning", RETURNED: "destructive" };
type TaskFilter = "ALL" | "NOT_SENT" | "SENT";

type View = "plan" | "manual" | "daily";
/** Each tab names what it does and says so under the page title (Edit Labels: Auto Task Management). */
const VIEWS = {
  plan: { label: "task_mgmt.tab.planning", help: "task_mgmt.tab.planning_help" },
  manual: { label: "task_mgmt.tab.manual", help: "task_mgmt.tab.manual_help" },
  daily: { label: "task_mgmt.tab.rescheduling", help: "task_mgmt.tab.rescheduling_help" },
} as const;

export function AutoTaskManagementPage() {
  const [view, setView] = useViewState<View>("auto-task-management-page.view", "plan", "step");
  const T = useLabels({ plan: VIEWS.plan.label, manual: VIEWS.manual.label, daily: VIEWS.daily.label });
  const help = useLabel(VIEWS[view].help);
  const group = useLabel("task_mgmt.tab.group");
  return (
    <div className="space-y-5">
      <PageHeader crumbs={[{ label: "Planning", labelKey: "nav.section.planning" }, { label: "Auto Task Management", labelKey: "nav.auto_tasks" }]} title={<L k="nav.auto_tasks" />} subtitle={help}>
        <div role="group" aria-label={group} data-auto-task-view className="inline-flex flex-wrap gap-0.5 rounded-md border bg-background p-0.5 text-sm">
          {(Object.keys(VIEWS) as View[]).map((v) => (
            <button key={v} type="button" aria-pressed={view === v} onClick={() => setView(v)} data-view={v}
              className={cn("rounded px-3 py-1.5 font-medium transition-colors", view === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{T[v]}</button>
          ))}
        </div>
      </PageHeader>
      {view === "plan" ? <PlanAutoTasks /> : view === "manual" ? <ManualTasksTab /> : <DailyTaskLimits />}
    </div>
  );
}

function PlanAutoTasks() {
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery<AutoTaskBoard>({ queryKey: BOARD_KEY, queryFn: () => api.get<AutoTaskBoard>("/api/auto-tasks/planning") });
  const [states, setStates] = useViewState<string[]>("auto-task-management-page.states", []);
  const [types, setTypes] = useViewState<string[]>("auto-task-management-page.types", []);
  const [statuses, setStatuses] = useViewState<string[]>("auto-task-management-page.statuses", []);
  const [taskFilter, setTaskFilter] = useViewState<TaskFilter>("auto-task-management-page.taskFilter", "ALL");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [sendOpen, setSendOpen] = useState(false);
  const [abandonRow, setAbandonRow] = useState<AutoTaskBoardRow | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const rows = useMemo(() => (data?.rows ?? []).filter((r) =>
    (states.length === 0 || states.includes(r.stateId ?? "")) &&
    (types.length === 0 || types.includes(r.planType)) &&
    (statuses.length === 0 || statuses.includes(r.status)) &&
    (taskFilter === "ALL" || (taskFilter === "SENT" ? r.openTask != null : r.openTask == null))), [data, states, types, statuses, taskFilter]);
  const selectable = rows.filter((r) => !r.openTask);
  const selectedRows = (data?.rows ?? []).filter((r) => selected.has(rowKey(r)) && !r.openTask);
  const allChecked = selectable.length > 0 && selectable.every((r) => selected.has(rowKey(r)));
  const toggle = (k: string) => setSelected((s) => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });
  const toggleAll = () => setSelected((s) => {
    const n = new Set(s);
    if (allChecked) selectable.forEach((r) => n.delete(rowKey(r))); else selectable.forEach((r) => n.add(rowKey(r)));
    return n;
  });

  return (
    <div className="space-y-5">
      {isLoading || !data ? (error ? <p className="text-sm text-destructive">{(error as Error).message}</p> : <Skeleton className="h-64 w-full" />) : (
        <>
          <AutomaticSendSchedule />
          <RescheduleSettings board={data} onSaved={() => qc.invalidateQueries({ queryKey: BOARD_KEY })} />
          <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-background p-3">
            <FilterBox label="State">
              <SearchableMultiSelect options={data.states.map((s) => ({ value: s.id, label: s.name }))} value={states} onChange={setStates}
                label="States" placeholder="All states" searchPlaceholder="Search states" emptyText="No states" noMatchText="No match" removeLabel="Remove" unavailableLabel="Unavailable" />
            </FilterBox>
            <FilterBox label="Planning">
              <SearchableMultiSelect options={data.planTypes.map((t) => ({ value: t, label: PLAN_TYPE_LABEL[t] }))} value={types} onChange={setTypes}
                label="Planning" placeholder="All planning" searchPlaceholder="Search planning" emptyText="None" noMatchText="No match" removeLabel="Remove" unavailableLabel="Unavailable" />
            </FilterBox>
            <FilterBox label="Status">
              <SearchableMultiSelect options={(Object.keys(PENDING_STATUS_LABEL) as PendingStatus[]).map((s) => ({ value: s, label: PENDING_STATUS_LABEL[s] }))} value={statuses} onChange={setStatuses}
                label="Status" placeholder="All statuses" searchPlaceholder="Search" emptyText="None" noMatchText="No match" removeLabel="Remove" unavailableLabel="Unavailable" />
            </FilterBox>
            <FilterBox label="Task">
              <div className="inline-flex rounded-md border bg-background p-0.5 text-sm">
                {([["ALL", "All"], ["NOT_SENT", "Not sent"], ["SENT", "Task open"]] as const).map(([v, l]) => (
                  <button key={v} type="button" onClick={() => setTaskFilter(v)} className={cn("rounded px-3 py-1 font-medium", taskFilter === v ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>{l}</button>
                ))}
              </div>
            </FilterBox>
            <div className="ml-auto flex items-center gap-2">
              <span className="text-sm text-muted-foreground">{selectedRows.length} selected</span>
              <Button size="sm" disabled={!data.canSend || selectedRows.length === 0} onClick={() => { setNotice(null); setSendOpen(true); }}>
                <Send className="h-4 w-4" /> Send Auto Task
              </Button>
            </div>
          </div>
          {notice && <p role="status" className="whitespace-pre-line rounded-md border bg-muted/30 px-3 py-2 text-sm">{notice}</p>}
          <div className="overflow-x-auto rounded-lg border bg-background">
            <Table className="min-w-[1000px]">
              <TableHeader><TableRow>
                <TableHead className="w-10"><input type="checkbox" aria-label="Select all" checked={allChecked} disabled={selectable.length === 0 || !data.canSend} onChange={toggleAll} /></TableHead>
                <TableHead>Sales Officer</TableHead>
                <TableHead>State</TableHead>
                <TableHead>Planning</TableHead>
                <TableHead>Period</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Auto Task</TableHead>
                <TableHead className="w-12" />
              </TableRow></TableHeader>
              <TableBody>
                {rows.length === 0 ? (
                  <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">No pending plans</TableCell></TableRow>
                ) : rows.map((r) => {
                  const k = rowKey(r);
                  return (
                    <TableRow key={k} data-plan-key={r.planKey}>
                      <TableCell><input type="checkbox" aria-label={`Select ${r.officerName} ${PLAN_TYPE_LABEL[r.planType]} ${r.periodLabel}`} checked={selected.has(k) && !r.openTask} disabled={!!r.openTask || !data.canSend} onChange={() => toggle(k)} /></TableCell>
                      <TableCell className="font-medium">{r.officerName}</TableCell>
                      <TableCell>{r.stateName ?? "—"}</TableCell>
                      <TableCell>{PLAN_TYPE_LABEL[r.planType]}</TableCell>
                      <TableCell>{r.periodLabel}</TableCell>
                      <TableCell><Badge variant={STATUS_TONE[r.status]}>{PENDING_STATUS_LABEL[r.status]}</Badge></TableCell>
                      <TableCell className="text-sm">
                        {r.openTask ? (
                          <span>Open · {formatDmy(r.openTask.taskDate)}{r.openTask.rescheduleCount > 0 && <span className="text-muted-foreground"> · rescheduled {r.openTask.rescheduleCount}/{r.openTask.maxReschedules}</span>}</span>
                        ) : r.lastTask ? (
                          <span className="text-muted-foreground" title={r.lastTask.abandonReason ?? undefined}>Abandoned by {r.lastTask.abandonedByName ?? "—"}{r.lastTask.abandonedAt ? ` · ${formatDmy(r.lastTask.abandonedAt.slice(0, 10))}` : ""}</span>
                        ) : <span className="text-muted-foreground">Not sent</span>}
                      </TableCell>
                      <TableCell className="text-right">
                        {r.openTask && data.canSend && (
                          <DropdownMenu>
                            <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" title="Actions"><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                              <DropdownMenuItem onSelect={() => setAbandonRow(r)}><Ban className="h-4 w-4" /> Abandon task</DropdownMenuItem>
                            </DropdownMenuContent>
                          </DropdownMenu>
                        )}
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </div>
          {sendOpen && (
            <SendDialog board={data} rows={selectedRows} onClose={() => setSendOpen(false)} onSent={(res) => {
              setSendOpen(false); setSelected(new Set());
              setNotice(`${res.sent} task${res.sent === 1 ? "" : "s"} sent.${res.skipped.length ? `\nSkipped ${res.skipped.length}:\n${res.skipped.map((s) => `• ${s.officerName} — ${s.title}: ${s.reason}`).join("\n")}` : ""}`);
              qc.invalidateQueries({ queryKey: BOARD_KEY });
            }} />
          )}
          {!!data.unavailableTasks?.length && (
            <details className="rounded-lg border bg-background p-3 text-sm">
              <summary className="cursor-pointer font-medium">Recently unavailable tasks</summary>
              <ul className="mt-2 space-y-2">
                {data.unavailableTasks.map((task) => (
                  <li key={task.id}>{task.officerName} · {task.title}
                    <div className="text-muted-foreground">{task.abandonReason}</div>
                  </li>
                ))}
              </ul>
            </details>
          )}
          {abandonRow?.openTask && (
            <AdminAbandonDialog row={abandonRow} onClose={() => setAbandonRow(null)} onDone={() => { setAbandonRow(null); qc.invalidateQueries({ queryKey: BOARD_KEY }); }} />
          )}
        </>
      )}
    </div>
  );
}

function FilterBox({ label, children }: { label: string; children: React.ReactNode }) {
  return <div className="w-52 space-y-1"><Label className="text-xs text-muted-foreground">{label}</Label>{children}</div>;
}

type ScheduleConfig = { schedule: AutomaticSchedule; lastRun: AutomaticRun | null; canUpdate: boolean };

function AutomaticSendSchedule() {
  const qc = useQueryClient();
  const key = ["auto-tasks", "schedule"];
  const config = useQuery<ScheduleConfig>({ queryKey: key, queryFn: () => api.get("/api/auto-tasks/schedule") });
  const [draft, setDraft] = useState<AutomaticSchedule | null>(null);
  const [saved, setSaved] = useState(false);
  const schedule = draft ?? config.data?.schedule;
  const datePrefix = useLabel("task_mgmt.schedule.date_prefix");
  const dateSuffix = useLabel("task_mgmt.schedule.date_suffix");
  const save = useMutation({
    mutationFn: (next: AutomaticSchedule) => api.put<AutomaticSchedule>("/api/auto-tasks/schedule", next),
    onSuccess: (next) => {
      qc.setQueryData<ScheduleConfig>(key, (current) => current && { ...current, schedule: next });
      setDraft(null);
      setSaved(true);
    },
  });
  return (
    <details className="rounded-lg border bg-background p-3 text-sm">
      <summary className="cursor-pointer font-medium">Automatic Send Schedule</summary>
      <p className="mt-2 text-muted-foreground">Runs daily at 7:00 am India time. A day beyond the end of a short month runs on its last day.</p>
      {config.isError && <p role="alert" className="text-destructive">Unable to load the schedule.</p>}
      {schedule && (
        <form className="mt-3 space-y-3" onSubmit={(event) => { event.preventDefault(); save.mutate(schedule); }}>
          <fieldset disabled={!config.data?.canUpdate || save.isPending} className="space-y-2">
            {scheduleRules.map(({ key: ruleKey, label }) => (
              <div key={ruleKey} className="flex flex-wrap items-center gap-3">
                <label className="flex min-w-56 items-center gap-2">
                  <input type="checkbox" checked={schedule[ruleKey].enabled} onChange={(event) => {
                    setSaved(false);
                    setDraft({ ...schedule, [ruleKey]: { ...schedule[ruleKey], enabled: event.target.checked } });
                  }} />
                  {label}
                </label>
                {/* "Date [2] of the month": the editable number is the date of each month the rule sends on. */}
                <label className="flex items-center gap-2" data-schedule-date={ruleKey}>{datePrefix}
                  <Input aria-label={`${label}: ${datePrefix} ${dateSuffix}`} className="w-20" type="number" min={1} max={31} required
                    value={schedule[ruleKey].day || ""} onChange={(event) => {
                      setSaved(false);
                      setDraft({ ...schedule, [ruleKey]: { ...schedule[ruleKey], day: Number(event.target.value) } });
                    }} />
                  {dateSuffix}
                </label>
              </div>
            ))}
          </fieldset>
          {config.data?.canUpdate && <Button type="submit" size="sm" disabled={!draft || save.isPending}><Save className="h-4 w-4" /> Save schedule</Button>}
          {saved && <span className="ml-2" role="status">Schedule saved.</span>}
          {save.error && <p role="alert" className="text-destructive">{save.error.message}</p>}
        </form>
      )}
      {config.data?.lastRun && (
        <div className="mt-3 space-y-1">
          <p>Latest run {formatDmy(config.data.lastRun.date)} · {config.data.lastRun.sent} sent · {config.data.lastRun.skipped.length} skipped</p>
          {!!config.data.lastRun.sentTasks?.length && <details>
            <summary className="cursor-pointer">Sent tasks</summary>
            <ul className="mt-1 space-y-1">
              {config.data.lastRun.sentTasks.map((task, index) => <li key={index}>{task.officerName} · {task.title}</li>)}
            </ul>
          </details>}
          {config.data.lastRun.skipped.length > 0 && <details>
            <summary className="cursor-pointer">Skipped tasks</summary>
            <ul className="mt-1 space-y-1">
              {config.data.lastRun.skipped.map((task, index) => <li key={index}>{task.officerName} · {task.title} · {task.reason}</li>)}
            </ul>
          </details>}
        </div>
      )}
    </details>
  );
}

function RescheduleSettings({ board, onSaved }: { board: AutoTaskBoard; onSaved: () => void }) {
  const [days, setDays] = useState(String(board.limits.maxRescheduleDays));
  const [times, setTimes] = useState(String(board.limits.maxReschedules));
  const [msg, setMsg] = useState<string | null>(null);
  const save = useMutation({
    mutationFn: () => api.put("/api/auto-tasks/settings", { maxRescheduleDays: Number(days), maxReschedules: Number(times) }),
    onSuccess: () => { setMsg("Saved"); onSaved(); },
    onError: (e) => setMsg((e as Error).message),
  });
  const dirty = days !== String(board.limits.maxRescheduleDays) || times !== String(board.limits.maxReschedules);
  return (
    <div className="flex flex-wrap items-end gap-3 rounded-lg border bg-background p-3">
      <div className="mr-2 text-sm">
        <p className="font-medium">Planning task reschedule limit</p>
        <p className="text-xs text-muted-foreground">Default for every task sent; a send can override it.</p>
      </div>
      <LimitField id="limit-days" label="Max days ahead per reschedule" value={days} onChange={setDays} bounds={LIMIT_BOUNDS.maxRescheduleDays} disabled={!board.canUpdateSettings} />
      <LimitField id="limit-times" label="Max times" value={times} onChange={setTimes} bounds={LIMIT_BOUNDS.maxReschedules} disabled={!board.canUpdateSettings} />
      <Button size="sm" variant="outline" disabled={!board.canUpdateSettings || !dirty || save.isPending} onClick={() => { setMsg(null); save.mutate(); }}><Save className="h-4 w-4" /> Save</Button>
      {msg && <span className="text-xs text-muted-foreground">{msg}</span>}
    </div>
  );
}

function LimitField({ id, label, value, onChange, bounds, disabled }: { id: string; label: string; value: string; onChange: (v: string) => void; bounds: { min: number; max: number }; disabled?: boolean }) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-xs text-muted-foreground">{label}</Label>
      <Input id={id} type="number" inputMode="numeric" min={bounds.min} max={bounds.max} className="h-9 w-28" value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)} />
    </div>
  );
}

function SendDialog({ board, rows, onClose, onSent }: { board: AutoTaskBoard; rows: AutoTaskBoardRow[]; onClose: () => void; onSent: (r: SendResult) => void }) {
  const [taskDate, setTaskDate] = useState(board.today);
  const [override, setOverride] = useState(false);
  const [days, setDays] = useState(String(board.limits.maxRescheduleDays));
  const [times, setTimes] = useState(String(board.limits.maxReschedules));
  const [err, setErr] = useState<string | null>(null);
  const send = useMutation({
    mutationFn: () => api.post<SendResult>("/api/auto-tasks/planning/send", {
      items: rows.map((r) => ({ officerId: r.officerId, planKey: r.planKey })), taskDate,
      ...(override ? { maxRescheduleDays: Number(days), maxReschedules: Number(times) } : {}),
    }),
    onSuccess: onSent,
    onError: (e) => setErr((e as Error).message),
  });
  const officers = new Set(rows.map((r) => r.officerId)).size;
  const byType = rows.reduce<Record<string, number>>((m, r) => { m[r.planType] = (m[r.planType] ?? 0) + 1; return m; }, {});
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Send Auto Task</DialogTitle></DialogHeader>
        <div className="space-y-3 text-sm">
          <p>{rows.length} plan{rows.length === 1 ? "" : "s"} · {officers} officer{officers === 1 ? "" : "s"}</p>
          <ul className="list-disc pl-5 text-muted-foreground">
            {(Object.keys(byType) as PlanType[]).map((t) => <li key={t}>{PLAN_TYPE_LABEL[t]}: {byType[t]}</li>)}
          </ul>
          <div className="space-y-1">
            <Label>Task date</Label>
            <DateInputDMY aria-label="Task date" className="w-44" min={board.today} value={taskDate} onChange={(v) => setTaskDate(v || board.today)} />
          </div>
          <label className="flex items-center gap-2"><input type="checkbox" checked={override} onChange={(e) => setOverride(e.target.checked)} /> Override the reschedule limit for these tasks</label>
          {override ? (
            <div className="flex gap-3">
              <LimitField id="send-days" label="Max days ahead" value={days} onChange={setDays} bounds={LIMIT_BOUNDS.maxRescheduleDays} />
              <LimitField id="send-times" label="Max times" value={times} onChange={setTimes} bounds={LIMIT_BOUNDS.maxReschedules} />
            </div>
          ) : (
            <p className="text-xs text-muted-foreground">Reschedule limit: up to {board.limits.maxRescheduleDays} days ahead, {board.limits.maxReschedules} times.</p>
          )}
          {err && <p className="text-xs text-destructive">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={send.isPending || !taskDate || taskDate < board.today} onClick={() => { setErr(null); send.mutate(); }}><Send className="h-4 w-4" /> Send</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AdminAbandonDialog({ row, onClose, onDone }: { row: AutoTaskBoardRow; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.post(`/api/auto-tasks/planning/${row.openTask!.id}/abandon`, { reason }),
    onSuccess: onDone,
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader><DialogTitle>Abandon task</DialogTitle></DialogHeader>
        <p className="text-sm">{row.officerName}: {row.openTask!.title}. The task leaves their Daily Work; the plan stays on this list and can be sent again.</p>
        <Textarea placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        {err && <p className="text-xs text-destructive">{err}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={m.isPending} onClick={() => { setErr(null); m.mutate(); }}><Ban className="h-4 w-4" /> Abandon</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
