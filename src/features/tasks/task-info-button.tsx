"use client";

import { useState } from "react";
import { Info } from "lucide-react";
import { formatDMY } from "@/lib/date-format";
import { cn } from "@/lib/utils";
import { Dialog, DialogContent, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { useLabel } from "@/features/labels/label-ui";

export interface TaskCancellationInfo { at: string | null; by: string | null; reason: string | null }

/**
 * ⓘ — reads a task's saved Details (the creator's instructions) and, for a cancelled task, who cancelled it, when and why. The same button is used on the Calendar task, its Daily Work
 * row, Performance → Tasks and Auto Task Management → Manual Tasks, so the instructions read the same everywhere. Nothing to show → no button.
 */
export function TaskInfoButton({ details, cancellation = null, heading, className }: { details: string | null | undefined; cancellation?: TaskCancellationInfo | null; heading?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const L = {
    open: useLabel("task_mgmt.info.open"), title: useLabel("task_mgmt.info.title"), details: useLabel("task_mgmt.info.details"), none: useLabel("task_mgmt.info.no_details"),
    cancelled: useLabel("task_mgmt.info.cancelled"), by: useLabel("task_mgmt.info.cancelled_by"), reason: useLabel("task_mgmt.info.reason"),
  };
  const text = details?.trim() || "";
  if (!text && !cancellation) return null;
  const by = cancellation ? L.by.replace("{name}", cancellation.by ?? "—").replace("{date}", formatDMY(cancellation.at?.slice(0, 10) ?? null)) : "";
  return (
    <>
      <button type="button" aria-label={L.open} title={L.open} data-task-info onClick={(e) => { e.stopPropagation(); setOpen(true); }}
        className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring", className)}>
        <Info className="h-4 w-4" aria-hidden />
      </button>
      {open && (
        <Dialog open onOpenChange={setOpen}>
          <DialogContent className="max-w-md">
            <DialogHeader><DialogTitle>{heading || L.title}</DialogTitle></DialogHeader>
            <div className="space-y-3 text-sm" data-task-info-body>
              <div>
                <div className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{L.details}</div>
                <p className="mt-1 whitespace-pre-wrap">{text || <span className="text-muted-foreground">{L.none}</span>}</p>
              </div>
              {cancellation && (
                <div className="rounded-md border border-muted bg-muted/30 p-2" data-task-cancellation>
                  <div className="font-medium">{L.cancelled}</div>
                  {(cancellation.by || cancellation.at) && <div className="text-xs text-muted-foreground">{by}</div>}
                  {cancellation.reason && <p className="mt-1 whitespace-pre-wrap"><span className="text-muted-foreground">{L.reason}: </span>{cancellation.reason}</p>}
                </div>
              )}
            </div>
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}
