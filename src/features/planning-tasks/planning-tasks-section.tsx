"use client";
import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Ban, CalendarClock, Check, MoreVertical } from "lucide-react";
import { api } from "@/lib/api-client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Badge } from "@/components/ui/badge";
import { DateInputDMY } from "@/components/ui/date-input-dmy";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import type { MyPlanningTask, MyPlanningTasks } from "./service.server";
import { PLAN_TYPE_LABEL, addDaysIso, formatDmy, type PlanType } from "./planning-tasks";

export const PLANNING_TASKS_KEY = (date: string) => ["planning-tasks", date] as const;

/** Where the owner goes to finish each kind of plan. */
export const PLAN_HREF: Record<PlanType, string> = {
  SEASONAL_SALES: "/planning/sales", MONTHLY_SALES: "/planning/sales",
  MONTHLY_RECOVERY: "/planning/recovery", WEEKLY_RECOVERY: "/planning/recovery",
  PARTY_SEASONAL: "/planning/party", PARTY_MONTHLY: "/planning/party",
};

export function usePlanningTasks(date: string) {
  return useQuery<MyPlanningTasks>({ queryKey: PLANNING_TASKS_KEY(date), queryFn: () => api.get<MyPlanningTasks>(`/api/daily-work/planning-tasks?date=${date}`) });
}

/**
 * Daily Work → Planning. The Admin's Auto Task Management sends these; each OPEN task due on or before this date needs
 * Completed (only once the plan has left Draft — otherwise a pop-up asks to submit it first), Reschedule (within the task's limit)
 * or Abandon (⋮, with a reason) before the Daily Report can be submitted. A task closes by itself once its plan is submitted.
 */
export function PlanningTasksSection({ workDate, locked }: { workDate: string; locked: boolean }) {
  const qc = useQueryClient();
  const { data, isLoading } = usePlanningTasks(workDate);
  const [submitFirst, setSubmitFirst] = useState<{ task: MyPlanningTask; message: string } | null>(null);
  const [reschedule, setReschedule] = useState<MyPlanningTask | null>(null);
  const [abandon, setAbandon] = useState<MyPlanningTask | null>(null);
  const [error, setError] = useState<string | null>(null);
  const refresh = () => { qc.invalidateQueries({ queryKey: ["planning-tasks"] }); qc.invalidateQueries({ queryKey: ["daily-work-status"] }); };
  const complete = useMutation({
    mutationFn: (task: MyPlanningTask) => api.post(`/api/daily-work/planning-tasks/${task.id}/complete`, {}),
    onSuccess: () => { setError(null); refresh(); },
    onError: (e, task) => {
      const message = (e as Error).message;
      if (/submit/i.test(message)) setSubmitFirst({ task, message }); else setError(message);
      refresh();
    },
  });
  const tasks = data?.due ?? [];
  return (
    <div className="space-y-3" data-planning-tasks>
      {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
      <div className="overflow-x-auto rounded-lg border bg-background">
        <Table className="min-w-[860px]">
          <TableHeader><TableRow>
            <TableHead>Planning Task</TableHead>
            <TableHead className="w-40">Task Date</TableHead>
            <TableHead className="w-36">Rescheduled</TableHead>
            <TableHead className="w-36">Sent by</TableHead>
            <TableHead className="w-64 text-right">Action</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {isLoading ? (
              <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">Loading…</TableCell></TableRow>
            ) : tasks.length === 0 ? (
              <TableRow><TableCell colSpan={5} className="py-6 text-center text-muted-foreground">No planning tasks for this day</TableCell></TableRow>
            ) : tasks.map((t) => (
              <TableRow key={t.id} data-task-id={t.id}>
                <TableCell>
                  <div className="font-medium">{t.title}</div>
                  {t.needsUnlock && <Badge variant="warning">Needs admin unlock</Badge>}
                  <div className="text-xs text-muted-foreground">{PLAN_TYPE_LABEL[t.planType]} · {t.periodLabel}</div>
                </TableCell>
                <TableCell>
                  {formatDmy(t.taskDate)} {t.overdue && <Badge variant="destructive" className="ml-1">Overdue</Badge>}
                </TableCell>
                <TableCell className="tabular-nums">{t.rescheduleCount} / {t.maxReschedules}</TableCell>
                <TableCell className="text-sm">{t.createdByName}</TableCell>
                <TableCell className="text-right">
                  <div className="inline-flex items-center gap-1">
                    <Button size="sm" variant="outline" disabled={locked || complete.isPending} onClick={() => { setError(null); complete.mutate(t); }}>
                      <Check className="h-4 w-4" /> Completed
                    </Button>
                    <Button size="sm" variant="outline" disabled={locked || t.reschedulesLeft === 0} title={t.reschedulesLeft === 0 ? "Reschedule limit reached" : undefined} onClick={() => setReschedule(t)}>
                      <CalendarClock className="h-4 w-4" /> Reschedule
                    </Button>
                    <DropdownMenu>
                      <DropdownMenuTrigger asChild><Button size="sm" variant="ghost" title="More" disabled={locked}><MoreVertical className="h-4 w-4" /></Button></DropdownMenuTrigger>
                      <DropdownMenuContent align="end">
                        <DropdownMenuItem onSelect={() => setAbandon(t)}><Ban className="h-4 w-4" /> Abandon</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {data && data.upcoming > 0 && <p className="text-xs text-muted-foreground">{data.upcoming} more planning task{data.upcoming === 1 ? "" : "s"} scheduled for later dates.</p>}

      {submitFirst && (
        <Dialog open onOpenChange={(o) => { if (!o) setSubmitFirst(null); }}>
          <DialogContent className="max-w-md" data-submit-first>
            <DialogHeader>
              <DialogTitle>Submit the plan first</DialogTitle>
              <DialogDescription>{submitFirst.message}</DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button variant="outline" onClick={() => setSubmitFirst(null)}>OK</Button>
              <Button asChild><a href={PLAN_HREF[submitFirst.task.planType]}>Open planning</a></Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      )}
      {reschedule && <RescheduleDialog task={reschedule} today={data?.today ?? workDate} onClose={() => setReschedule(null)} onDone={() => { setReschedule(null); refresh(); }} />}
      {abandon && <AbandonDialog task={abandon} onClose={() => setAbandon(null)} onDone={() => { setAbandon(null); refresh(); }} />}
    </div>
  );
}

function RescheduleDialog({ task, today, onClose, onDone }: { task: MyPlanningTask; today: string; onClose: () => void; onDone: () => void }) {
  const min = addDaysIso(today, 1);
  const [date, setDate] = useState(min);
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.post(`/api/daily-work/planning-tasks/${task.id}/reschedule`, { date, reason }),
    onSuccess: onDone,
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Reschedule</DialogTitle>
          <DialogDescription>{task.title}. You can move it up to {task.maxRescheduleDays} day{task.maxRescheduleDays === 1 ? "" : "s"} ahead (until {formatDmy(task.rescheduleMaxDate)}); {task.reschedulesLeft} reschedule{task.reschedulesLeft === 1 ? "" : "s"} left.</DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1"><Label>New date</Label><DateInputDMY aria-label="New date" className="w-44" min={min} max={task.rescheduleMaxDate} value={date} onChange={(v) => setDate(v || min)} /></div>
          <Textarea placeholder="Reason (optional)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
          {err && <p className="text-xs text-destructive">{err}</p>}
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button disabled={m.isPending || !date} onClick={() => { setErr(null); m.mutate(); }}><CalendarClock className="h-4 w-4" /> Reschedule</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

function AbandonDialog({ task, onClose, onDone }: { task: MyPlanningTask; onClose: () => void; onDone: () => void }) {
  const [reason, setReason] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const m = useMutation({
    mutationFn: () => api.post(`/api/daily-work/planning-tasks/${task.id}/abandon`, { reason }),
    onSuccess: onDone,
    onError: (e) => setErr((e as Error).message),
  });
  return (
    <Dialog open onOpenChange={(o) => { if (!o) onClose(); }}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Abandon task</DialogTitle>
          <DialogDescription>{task.title}. The task is closed; the plan itself is not changed.</DialogDescription>
        </DialogHeader>
        <Textarea placeholder="Reason (required)" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={500} />
        {err && <p className="text-xs text-destructive">{err}</p>}
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>Cancel</Button>
          <Button variant="destructive" disabled={m.isPending || reason.trim().length < 3} onClick={() => { setErr(null); m.mutate(); }}><Ban className="h-4 w-4" /> Abandon</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
