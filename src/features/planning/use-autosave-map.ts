"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { AutosaveMapController, isTransientFailure, messageOf } from "./autosave-map-controller";
import { keepUnsaved, takeUnsaved, trackLeavingSave } from "./leaving-saves";

/**
 * Shared autosave core for the planning edit contexts.
 *
 * PlanEditProvider (Sales seasonal), MonthlyEditProvider (Sales monthly) and the Recovery Month / Week grids edit a keyed map of cells with the same mechanics —
 * optimistic local state, a dirty set, a debounced flush and a "saving" flag. The providers keep their own cell shapes, keys, payloads and endpoints and only
 * supply a `persist` function and an AutosaveTarget (the grid is wrapped in AfterLeavingSave with the same `saveKey`). The ordering rules (one save in
 * flight, revisions, trailing save, failure handling) live in AutosaveMapController.
 */
export interface AutosaveTarget<T> {
  /** Names the save target. */
  saveKey: string;
  /** The plan as the person knows it — shown if its last edits could not be saved after leaving. */
  title: string;
  /** One unsaved cell in words, e.g. "Dealer · Product: 5 → 8". */
  describe: (key: string, value: T) => string;
  canEdit: (key: string) => boolean;
  /** Read the plan again after the server refused a save (it may be locked now). */
  reread: () => Promise<unknown>;
}

export interface AutosaveMap<T> {
  values: Record<string, T>;
  saving: boolean;
  /** The last save failed: its edits are still on screen and still pending (not saved). */
  failed: boolean;
  error: string | null;
  /** Cells with edits the server has not confirmed yet. */
  pending: number;
  /** Replace one entry's value and schedule a debounced save. */
  update: (key: string, next: T) => void;
  /** Persist any pending (dirty) changes immediately; rejects if the save fails (the edits stay pending). */
  flush: () => Promise<void>;
  /** Show values the server stored through another path (Admin Edit). Cells with unsaved edits keep them. */
  adopt: (stored: Record<string, T>) => void;
}

export function useAutosaveMap<T>(
  initial: Record<string, T>,
  persist: (dirtyKeys: string[], snapshot: Record<string, T>) => Promise<void>,
  target: AutosaveTarget<T>,
  delay = 1200,
): AutosaveMap<T> {
  // Keep the latest persist without re-creating the controller on every render.
  const persistRef = useRef(persist);
  persistRef.current = persist;
  const [state, setState] = useState(() => ({ values: initial, saving: false, failed: false, error: null as string | null, pending: 0 }));
  const controllerRef = useRef<AutosaveMapController<T> | null>(null);
  if (controllerRef.current === null) {
    controllerRef.current = new AutosaveMapController<T>(initial, { persist: (keys, snapshot) => persistRef.current(keys, snapshot), onState: setState, delay });
  }
  const controller = controllerRef.current;
  // A new baseline (another plan / version — the callers seed `initial` once per plan identity) starts a new save stream; skip the first render.
  // `committed` belongs to the last COMMITTED render (updated after the reset effect below), i.e. it is still the old stream's when `initial` changes.
  const committed = useRef({ persist, target });
  const href = useRef(""); // the page the edits were made on
  /** Nothing on screen can show this failure any more: keep the edits for the notice and for the next visit. */
  const keep = useCallback(async ({ target: t }: { target: AutosaveTarget<T> }, cells: Record<string, T>, err: unknown) => {
    const kept = Object.entries(cells).map(([k, value]) => [k, { value, line: t.describe(k, value) }] as const);
    if (kept.length > 0) keepUnsaved({ saveKey: t.saveKey, title: t.title, href: href.current, reason: messageOf(err), cells: Object.fromEntries(kept) });
    if (!isTransientFailure(err)) await t.reread();
  }, []);
  const seeded = useRef(initial);
  useEffect(() => {
    if (seeded.current === initial) return;
    seeded.current = initial;
    const old = committed.current;
    controller.reset(initial, (keys, snapshot) => {
      const done = old.persist(keys, snapshot).catch((err) => keep(old, Object.fromEntries(keys.map((k) => [k, snapshot[k]!])), err));
      trackLeavingSave(old.target.saveKey, done);
      return done;
    });
  }, [initial, controller, keep]);
  useEffect(() => { committed.current = { persist, target }; });
  // Edits that could not be saved when this plan was last left come back as unsaved edits, and are sent again.
  const { saveKey } = target;
  useEffect(() => {
    const kept = takeUnsaved(saveKey, (k) => k in seeded.current && committed.current.target.canEdit(k));
    if (Object.keys(kept).length > 0) href.current = here();
    for (const [k, value] of Object.entries(kept)) controller.update(k, value as T);
  }, [controller, saveKey]);
  // Leaving the editor saves what is pending (as the debounce timer did before), then stops all timers. React development Strict Mode runs a
  // setup → cleanup → setup probe without unmounting: the cleanup is deferred by a microtask so the second setup supersedes it (same as useDailyAutosave).
  const lifecycle = useRef(0);
  useEffect(() => {
    const counter = lifecycle;
    const generation = ++counter.current;
    return () => {
      queueMicrotask(() => {
        if (counter.current !== generation) return;
        const { pending, saving } = controller.state;
        const left = committed.current;
        const done = controller.flush().catch((err) => keep(left, controller.unsaved(), err)).finally(() => controller.dispose());
        if (pending > 0 || saving) trackLeavingSave(left.target.saveKey, done);
      });
    };
  }, [controller, keep]);

  const update = useCallback((k: string, next: T) => { href.current = here(); controller.update(k, next); }, [controller]);
  const adopt = useCallback((stored: Record<string, T>) => controller.adopt(stored), [controller]);
  const flush = useCallback(() => controller.flush(), [controller]);
  return { values: state.values, saving: state.saving, failed: state.failed, error: state.error, pending: state.pending, update, flush, adopt };
}

const here = () => window.location.pathname + window.location.search;
