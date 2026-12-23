"use client";
import { useCallback, useSyncExternalStore } from "react";
import Link from "next/link";
import { notifyManager, type QueryClient, type QueryKey } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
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

/**
 * Edits whose leaving save failed. The editor is gone, so they are kept here: UnsavedChangesNotice names them on whatever page the person is now, and the
 * editor of the same save target takes them back when it opens again. Kept in memory only, one entry per save target.
 */
export interface UnsavedChanges { saveKey: string; title: string; href: string; reason: string; cells: Record<string, { value: unknown; line: string }> }
let unsaved: readonly UnsavedChanges[] = [];
const setUnsaved = (next: readonly UnsavedChanges[]) => { unsaved = next; listeners.forEach((listener) => listener()); };

export function keepUnsaved(entry: UnsavedChanges): void {
  const before = unsaved.find((e) => e.saveKey === entry.saveKey);
  setUnsaved([...unsaved.filter((e) => e !== before), { ...entry, cells: { ...before?.cells, ...entry.cells } }]);
}

/** Hand the kept edits that can be edited now back to the editor; the others (the plan was locked meanwhile) stay in the notice. */
export function takeUnsaved(saveKey: string, editable: (cell: string) => boolean): Record<string, unknown> {
  const entry = unsaved.find((e) => e.saveKey === saveKey);
  if (!entry) return {};
  const cells = Object.entries(entry.cells);
  const taken = cells.filter(([k]) => editable(k));
  if (taken.length === 0) return {};
  const left = cells.filter(([k]) => !editable(k));
  setUnsaved(unsaved.flatMap((e) => (e !== entry ? [e] : left.length ? [{ ...e, cells: Object.fromEntries(left) }] : [])));
  return Object.fromEntries(taken.map(([k, c]) => [k, c.value]));
}

const SHOWN_LINES = 5;
/** App-wide: a plan was left and its last edits could not be saved. Stays until the plan is opened again or it is dismissed. */
export function UnsavedChangesNotice() {
  const entries = useSyncExternalStore(subscribe, () => unsaved, () => unsaved);
  return entries.length > 0 ? <UnsavedChangesList entries={entries} /> : null;
}

function UnsavedChangesList({ entries }: { entries: readonly UnsavedChanges[] }) {
  const L = {
    title: useLabel("sales_planning.autosave.left.title"), more: useLabel("sales_planning.autosave.left.more"),
    open: useLabel("sales_planning.autosave.left.open"), dismiss: useLabel("sales_planning.autosave.left.dismiss"),
  };
  return entries.map((e) => {
    const lines = Object.values(e.cells).map((c) => c.line);
    return (
      <div key={e.saveKey} role="alert" data-unsaved-changes className="shrink-0 border-b border-destructive/40 bg-destructive/10 px-4 py-2 text-sm md:px-6">
        <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
          <div className="min-w-0">
            <p className="font-medium text-destructive">{L.title.replace("{plan}", e.title)}</p>
            <p>{e.reason}</p>
            <ul className="mt-1 text-muted-foreground">
              {lines.slice(0, SHOWN_LINES).map((line, i) => <li key={i}>{line}</li>)}
              {lines.length > SHOWN_LINES && <li>{L.more.replace("{count}", String(lines.length - SHOWN_LINES))}</li>}
            </ul>
          </div>
          <div className="flex gap-2">
            <Button asChild size="sm" variant="outline"><Link href={e.href}>{L.open}</Link></Button>
            <Button size="sm" variant="ghost" onClick={() => setUnsaved(unsaved.filter((x) => x !== e))}>{L.dismiss}</Button>
          </div>
        </div>
      </div>
    );
  });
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

/**
 * Read the plan again after something other than its own autosave changed it (an Admin Edit, or a refusal because it was locked). Resolves with the new plan, or
 * undefined when it could not be read. A copy no screen is using is dropped, so the next visit opens from a fresh read instead of the outdated numbers.
 */
export async function rereadPlan<T>(qc: QueryClient, queryKey: QueryKey): Promise<T | undefined> {
  qc.removeQueries({ queryKey, exact: true, type: "inactive" });
  await qc.invalidateQueries({ queryKey });
  const state = qc.getQueryState<T>(queryKey);
  return state && !state.isInvalidated && state.status === "success" ? state.data : undefined;
}
