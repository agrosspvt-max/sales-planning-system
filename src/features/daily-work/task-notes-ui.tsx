"use client";

import { useQuery } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { useLabel } from "@/features/labels/label-ui";
import { TaskInfoButton } from "@/features/tasks/task-info-button";
import type { DailyTaskNote } from "./calendar-task-materialization.server";

/** The owner's task Details for one Daily Work date (one request per date, shared by every row through the query cache). */
export function useTaskNotes(date: string) {
  return useQuery<DailyTaskNote[]>({ queryKey: ["daily-work-task-notes", date], queryFn: () => api.get<DailyTaskNote[]>(`/api/daily-work/task-notes?date=${encodeURIComponent(date)}`), staleTime: 30_000 });
}

/** ⓘ on a Daily Work row that came from a Manual task with Details (several tasks on one row read together). */
export function RowTaskInfo({ date, entryId }: { date: string; entryId: string }) {
  const { data } = useTaskNotes(date);
  const heading = useLabel("task_mgmt.info.title");
  const notes = (Array.isArray(data) ? data : []).filter((n) => n.dailyWorkEntryId === entryId);
  if (notes.length === 0) return null;
  return <TaskInfoButton className="ml-1 align-middle" heading={heading} details={notes.map((n) => (notes.length > 1 && n.label ? `${n.label}: ${n.details}` : n.details)).join("\n\n")} />;
}

/** Visits / Others: their tasks are added to the day's one shared record, so each task's instructions are listed above it with its own ⓘ. */
export function TaskNotesStrip({ date, section }: { date: string; section: "VISITS" | "OTHERS" }) {
  const { data } = useTaskNotes(date);
  const title = useLabel("task_mgmt.daily_work.task_instructions");
  const assignedBy = useLabel("calendar.assigned_by");
  const notes = (Array.isArray(data) ? data : []).filter((n) => n.section === section);
  if (notes.length === 0) return null;
  return (
    <div className="rounded-lg border bg-background p-3 text-sm" data-task-notes={section}>
      <div className="mb-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{title}</div>
      <ul className="space-y-1">
        {notes.map((n, i) => (
          <li key={n.id} className="flex items-center gap-2">
            <span className="tabular-nums text-muted-foreground">{i + 1}.</span>
            <span className="min-w-0 flex-1 truncate">{n.details}</span>
            {n.assignedBy && <span className="shrink-0 text-xs text-muted-foreground">{assignedBy}: {n.assignedBy}</span>}
            <TaskInfoButton details={n.details} heading={title} />
          </li>
        ))}
      </ul>
    </div>
  );
}
