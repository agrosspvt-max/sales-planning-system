"use client";
import { useCallback, useSyncExternalStore } from "react";
import { notifyManager, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { Skeleton } from "@/components/ui/skeleton";
import { useLabel } from "@/features/labels/label-ui";

/**
 * Saves still running for an editor that is no longer on screen (see the unmount flush in useAutosaveMap), by save target.
 *
 * An editable grid takes its numbers from the cached plan ONCE, when it opens. If it opened before the previous visit's last save finished, it would keep the
 * old number, and its own saves could overtake the running one. So the grid of the same save target opens only after that save has ended.
 */
const leaving = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** `done` settles when the leaving editor has nothing left to send — saved or failed. */
export function trackLeavingSave(saveKey: string, done: Promise<void>): void {
  const change = (by: 1 | -1) => {
    const n = (leaving.get(saveKey) ?? 0) + by;
    if (n > 0) leaving.set(saveKey, n); else leaving.delete(saveKey);
    listeners.forEach((listener) => listener());
  };
  change(1);
  // Through React Query's own notification queue: the screens have received the saved numbers (written to the cache by the save) before the grid opens.
  void done.finally(() => notifyManager.schedule(() => change(-1)));
}

/** Renders the grid once no earlier save to the same target is running. */
export function AfterLeavingSave({ saveKey, children }: { saveKey: string; children: React.ReactNode }) {
  const waiting = useSyncExternalStore(subscribe, useCallback(() => leaving.has(saveKey), [saveKey]), () => false);
  return waiting ? <StillSaving /> : <>{children}</>;
}

function StillSaving() {
  return (
    <div role="status" className="space-y-2 text-sm text-muted-foreground" data-autosave="leaving">
      <span>{useLabel("sales_planning.autosave.saving")}</span>
      <Skeleton className="h-64 w-full" />
    </div>
  );
}

/**
 * Write the numbers a save stored into the cached plan. A read of the plan that is already running may have seen the database BEFORE the save, so its answer
 * is dropped (it would put the old numbers back) and the plan is read again. `reread` asks for that read in any case.
 */
export async function writeSavedPlan<T>(qc: QueryClient, queryKey: QueryKey, update: (cached: T) => T, { reread = false } = {}): Promise<void> {
  const target = { queryKey, exact: true };
  const reading = qc.isFetching(target) > 0;
  if (reading) await qc.cancelQueries(target);
  qc.setQueryData<T>(queryKey, (cached) => (cached ? update(cached) : cached));
  if (reading || reread) void qc.invalidateQueries(target);
}
