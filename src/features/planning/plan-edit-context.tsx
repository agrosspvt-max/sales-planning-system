"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { DealerMarkerScope } from "@/features/dealers/dealer-name-ui";
import { api } from "@/lib/api-client";
import { figuresForMode, isQuantityMode, type FlexFigures, type PlanningMode } from "@/lib/calc";
import { seasonalSeedValue } from "@/lib/seasonal-line";
import { AfterLeavingSave, rereadPlan, writeSavedPlan } from "./leaving-saves";
import { useAutosaveMap } from "./use-autosave-map";
import type { AdminChange } from "./admin-edit-ui";
import type { PlanDetail, PlanLineDetail, PackSizeColumn } from "./types";

/**
 * Shared live state for a Seasonal plan's workspace.
 *
 * Dealer Plan edits here; Product Plan and Dealer Summary READ the same live cells and
 * recompute instantly (no refetch / page refresh). Autosave (debounced) persists edits and
 * reuses the existing /lines endpoint — no business logic changes.
 */

interface Cell {
  packs: Record<string, number>;
  value: number;
}
type ValueMap = Record<string, Cell>; // key: dealerId|productId

const key = (dealerId: string, productId: string) => `${dealerId}|${productId}`;

// The line → season-mode seeding rule is shared with the Seasonal Plan Excel export (src/lib/seasonal-line.ts).
const seedValue = (l: PlanLineDetail, mode: PlanningMode): number => seasonalSeedValue(l, mode);

/** The lines save response: `lines` are the values exactly as stored (see saveLines). */
export interface SaveLinesResponse {
  lastSavedAt: string;
  lines?: { dealerId: string; productId: string; inputMode: PlanningMode | null; inputValue: number | null; packs: Record<string, number> }[];
}

/**
 * The cached plan after a successful lines save — the same stored fields getPlanDetail returns for those lines: a pack-size save merges the saved pack
 * quantities into the line's stored packs and clears the single value; a single-value save stores mode + value and keeps the packs. Nothing else changes.
 */
export function applySavedLines(detail: PlanDetail, saved: NonNullable<SaveLinesResponse["lines"]>, lastSavedAt: string): PlanDetail {
  const byKey = new Map(saved.map((l) => [key(l.dealerId, l.productId), l]));
  return {
    ...detail,
    lastSavedAt,
    dealers: detail.dealers.map((d) => {
      if (!d.lines.some((l) => byKey.has(key(d.dealerId, l.productId)))) return d;
      return {
        ...d,
        lines: d.lines.map((l) => {
          const s = byKey.get(key(d.dealerId, l.productId));
          if (!s) return l;
          return s.inputMode === null
            ? { ...l, inputMode: null, inputValue: null, packs: { ...l.packs, ...s.packs } }
            : { ...l, inputMode: s.inputMode, inputValue: s.inputValue };
        }),
      };
    }),
  };
}

export interface PlanEditContextValue {
  detail: PlanDetail;
  mode: PlanningMode;
  packMode: boolean;
  packColumns: PackSizeColumn[];
  packIds: string[];
  editable: boolean;
  saving: boolean;
  /** Autosave status: the last save failed (edits kept, still pending) / how many cells are not confirmed yet. */
  saveStatus: { failed: boolean; error: string | null; pending: number };
  lastSaved: string;
  cells: ValueMap;
  setPack: (dealerId: string, productId: string, packSizeId: string, n: number) => void;
  setValue: (dealerId: string, productId: string, n: number) => void;
  flush: () => Promise<void>;
  /** The active cell for a line (admin overlay when in Admin Edit Mode, else the autosave cell). */
  cellAt: (dealerId: string, productId: string) => Cell;
  /** Live input (pack sum or single value) for one cell. */
  cellInput: (dealerId: string, productId: string) => number;
  /** Live figures for one line, in the current mode. */
  lineFig: (dealerId: string, l: PlanLineDetail) => FlexFigures;
  /** True when the dealer has ≥1 SAVED quantity (completion is based on save, not typing). */
  dealerCompleted: (dealerId: string) => boolean;
  // --- Admin Edit Mode (Super Admin correction of an APPROVED plan) ---
  canAdminEdit: boolean;
  adminMode: boolean;
  adminSaving: boolean;
  adminError: string | null;
  enterAdminMode: () => void;
  cancelAdminMode: () => void;
  adminChanges: () => AdminChange[];
  adminSave: (reason: string) => Promise<void>;
}

const Ctx = createContext<PlanEditContextValue | null>(null);

/** The editable numbers of a loaded seasonal plan. */
function seasonalValues(detail: PlanDetail): ValueMap {
  const map: ValueMap = {};
  for (const d of detail.dealers) {
    for (const l of d.lines) {
      const packs: Record<string, number> = {};
      for (const { id } of detail.packSizes) packs[id] = l.packs[id] ?? 0;
      map[key(d.dealerId, l.productId)] = { packs, value: seedValue(l, detail.seasonalMode) };
    }
  }
  return map;
}

const linesUrl = (planId: string) => `/api/planning/season-plans/${planId}/lines`;

export function PlanEditProvider(props: { detail: PlanDetail; children: React.ReactNode }) {
  return <AfterLeavingSave saveKey={linesUrl(props.detail.id)}><PlanEditor {...props} /></AfterLeavingSave>;
}

function PlanEditor({ detail, children }: { detail: PlanDetail; children: React.ReactNode }) {
  const mode = detail.seasonalMode;
  const packMode = mode === "PACK_SIZE";
  const packColumns = detail.packSizes;
  const packIds = useMemo(() => packColumns.map((p) => p.id), [packColumns]);
  const editable = detail.canEdit;
  const qc = useQueryClient();

  // Admin Edit Mode: staged in a SEPARATE overlay so the officer autosave path is never touched. Cancel
  // just drops the overlay; nothing is persisted until Confirm Save posts to the dedicated admin endpoint.
  const canAdminEdit = !!detail.canAdminEdit;
  const [adminMode, setAdminMode] = useState(false);
  const [adminEdits, setAdminEdits] = useState<ValueMap>({});
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);
  const packNameById = useMemo(() => new Map(packColumns.map((p) => [p.id, p.name] as const)), [packColumns]);

  const initial = useMemo<ValueMap>(() => seasonalValues(detail), [detail]);

  // The editable grid is seeded ONCE per plan identity. `detail` may refresh (e.g. after a
  // No Plan change) without wiping in-progress edits — only a different plan reseeds cells.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const seed = useMemo(() => initial, [detail.id]);

  const [lastSaved, setLastSaved] = useState<string>(detail.lastSavedAt);
  // Snapshot of what has been PERSISTED (seeded from the loaded plan). Completion is derived
  // from this, so typing alone never marks a dealer complete — only a successful save does.
  const savedRef = useRef<ValueMap>(initial);
  useEffect(() => {
    savedRef.current = initial;
  }, [initial]);

  // Persist dirty lines through the existing /lines endpoint (mode-aware payload).
  const persist = useCallback(
    async (keys: string[], snapshot: ValueMap) => {
      const lines = keys.map((k) => {
        const [dId, pId] = k.split("|");
        const cell = snapshot[k] ?? { packs: {}, value: 0 };
        if (packMode) {
          return {
            dealerId: dId,
            productId: pId,
            mode: "PACK_SIZE" as const,
            packs: packIds.map((id) => ({ packSizeId: id, quantity: cell.packs[id] ?? 0 })),
          };
        }
        return { dealerId: dId, productId: pId, mode, value: cell.value };
      });
      const res = await api.patch<SaveLinesResponse>(linesUrl(detail.id), { lines });
      // Only after the save succeeds do these keys count as "saved".
      for (const k of keys) savedRef.current = { ...savedRef.current, [k]: snapshot[k] };
      setLastSaved(res.lastSavedAt);
      // Completion-based gating (Submit) reads the cached plan's stored quantities. The server returns exactly what it stored, so the cached plan is
      // updated from that instead of re-reading the whole plan. (An older server without `lines` → the previous full refresh.) The editable cells are
      // seeded once per plan identity, so neither path can overwrite newer local edits.
      if (res.lines) await writeSavedPlan<PlanDetail>(qc, ["plan", detail.id], (cached) => applySavedLines(cached, res.lines!, res.lastSavedAt));
      else qc.invalidateQueries({ queryKey: ["plan", detail.id] });
    },
    [packMode, packIds, mode, detail.id, qc],
  );

  const { values: cells, saving, failed: saveFailed, error: saveError, pending: savePending, update, flush, adopt } = useAutosaveMap<Cell>(seed, persist, {
    saveKey: linesUrl(detail.id),
    title: `Seasonal Plan · ${detail.officerName} · ${detail.seasonName}`,
    describe: (k, cell) => {
      const [dealerId, productId] = k.split("|");
      const dealer = detail.dealers.find((d) => d.dealerId === dealerId);
      const base = initial[k];
      const numbers = packMode
        ? packIds.filter((id) => (base?.packs[id] ?? 0) !== (cell.packs[id] ?? 0)).map((id) => `${packNameById.get(id) ?? id}: ${base?.packs[id] ?? 0} → ${cell.packs[id] ?? 0}`).join(", ")
        : `${base?.value ?? 0} → ${cell.value}`;
      return `${dealer?.dealerName ?? ""} · ${dealer?.lines.find((l) => l.productId === productId)?.productName ?? ""} · ${numbers}`;
    },
    canEdit: () => editable,
    reread: () => rereadPlan(qc, ["plan", detail.id]),
  });

  // The active cell for a line: the admin overlay while in Admin Edit Mode, otherwise the autosave cell.
  const cellAt = useCallback(
    (dealerId: string, productId: string): Cell => {
      const k = key(dealerId, productId);
      if (adminMode) return adminEdits[k] ?? initial[k] ?? { packs: {}, value: 0 };
      return cells[k] ?? { packs: {}, value: 0 };
    },
    [adminMode, adminEdits, cells, initial],
  );

  const setPack = useCallback(
    (dealerId: string, productId: string, packSizeId: string, n: number) => {
      const k = key(dealerId, productId);
      if (adminMode) {
        setAdminEdits((prev) => {
          const cell = prev[k] ?? initial[k] ?? { packs: {}, value: 0 };
          return { ...prev, [k]: { ...cell, packs: { ...cell.packs, [packSizeId]: n } } };
        });
        return;
      }
      if (!editable) return;
      const cell = cells[k] ?? { packs: {}, value: 0 };
      update(k, { ...cell, packs: { ...cell.packs, [packSizeId]: n } });
    },
    [adminMode, editable, cells, update, initial],
  );

  const setValue = useCallback(
    (dealerId: string, productId: string, n: number) => {
      const k = key(dealerId, productId);
      if (adminMode) {
        setAdminEdits((prev) => {
          const cell = prev[k] ?? initial[k] ?? { packs: {}, value: 0 };
          return { ...prev, [k]: { ...cell, value: n } };
        });
        return;
      }
      if (!editable) return;
      const cell = cells[k] ?? { packs: {}, value: 0 };
      update(k, { ...cell, value: n });
    },
    [adminMode, editable, cells, update, initial],
  );

  const cellInput = useCallback(
    (dealerId: string, productId: string) => {
      const cell = cellAt(dealerId, productId);
      return packMode ? packIds.reduce((s, id) => s + (cell.packs[id] ?? 0), 0) : cell.value;
    },
    [cellAt, packMode, packIds],
  );

  const lineFig = useCallback(
    (dealerId: string, l: PlanLineDetail): FlexFigures =>
      figuresForMode(mode, cellInput(dealerId, l.productId), l.rate, l.nbvPercent),
    [mode, cellInput],
  );

  // Depends on `saving` so the value (and progress bar) recompute right after each save.
  const dealerCompleted = useCallback(
    (dealerId: string): boolean => {
      const dealer = detail.dealers.find((d) => d.dealerId === dealerId);
      if (!dealer) return false;
      return dealer.lines.some((l) => {
        const cell = savedRef.current[key(dealerId, l.productId)];
        if (!cell) return false;
        const input = packMode ? Object.values(cell.packs).reduce((s, v) => s + (v || 0), 0) : cell.value;
        return input > 0;
      });
    },
    [detail, packMode, saving], // eslint-disable-line react-hooks/exhaustive-deps
  );

  const enterAdminMode = useCallback(() => { setAdminEdits(initial); setAdminError(null); setAdminMode(true); }, [initial]);
  const cancelAdminMode = useCallback(() => { setAdminMode(false); setAdminEdits({}); setAdminError(null); }, []);

  // Field-level diff of the overlay vs the approved baseline — drives the review dialog AND the payload.
  const adminChanges = useCallback((): AdminChange[] => {
    const out: AdminChange[] = [];
    for (const d of detail.dealers) {
      for (const l of d.lines) {
        const k = key(d.dealerId, l.productId);
        const cur = adminEdits[k] ?? initial[k];
        const base = initial[k];
        if (!cur || !base) continue;
        if (packMode) {
          for (const id of packIds) {
            const oldQ = base.packs[id] ?? 0;
            const newQ = cur.packs[id] ?? 0;
            if (oldQ !== newQ) out.push({ dealerName: d.dealerName, productName: l.productName, fieldName: `Pack ${packNameById.get(id) ?? id}`, oldValue: oldQ, newValue: newQ });
          }
        } else if (base.value !== cur.value) {
          out.push({ dealerName: d.dealerName, productName: l.productName, fieldName: `Planning Value (${mode})`, oldValue: base.value, newValue: cur.value });
        }
      }
    }
    return out;
  }, [detail, adminEdits, initial, packMode, packIds, packNameById, mode]);

  const adminSave = useCallback(async (reason: string) => {
    const lines: { dealerId: string; productId: string; mode: string; packs?: { packSizeId: string; quantity: number }[]; value?: number }[] = [];
    const changed: ValueMap = {};
    for (const d of detail.dealers) {
      for (const l of d.lines) {
        const k = key(d.dealerId, l.productId);
        const cur = adminEdits[k] ?? initial[k];
        const base = initial[k];
        if (!cur || !base) continue;
        const dirty = packMode ? packIds.some((id) => (base.packs[id] ?? 0) !== (cur.packs[id] ?? 0)) : base.value !== cur.value;
        if (!dirty) continue;
        changed[k] = cur;
        if (packMode) lines.push({ dealerId: d.dealerId, productId: l.productId, mode: "PACK_SIZE", packs: packIds.map((id) => ({ packSizeId: id, quantity: cur.packs[id] ?? 0 })) });
        else lines.push({ dealerId: d.dealerId, productId: l.productId, mode, value: cur.value });
      }
    }
    setAdminSaving(true);
    setAdminError(null);
    try {
      await api.post(`/api/planning/season-plans/${detail.id}/admin-edit`, { lines, reason });
      qc.invalidateQueries({ queryKey: ["group-product-plan"] });
      // The open grid keeps its own numbers: give it the ones just stored. Edit mode ends after the re-read, so the next edit starts from the new plan.
      adopt(changed);
      const fresh = await rereadPlan<PlanDetail>(qc, ["plan", detail.id]);
      if (fresh) adopt(seasonalValues(fresh));
      setAdminMode(false);
      setAdminEdits({});
    } catch (e) {
      setAdminError((e as Error).message);
      throw e;
    } finally {
      setAdminSaving(false);
    }
  }, [detail, adminEdits, initial, packMode, packIds, mode, qc, adopt]);

  // Memoized so consumers only re-render when a dependency actually changes.
  const saveStatus = useMemo(() => ({ failed: saveFailed, error: saveError, pending: savePending }), [saveFailed, saveError, savePending]);
  const value = useMemo<PlanEditContextValue>(
    () => ({ detail, mode, packMode, packColumns, packIds, editable, saving, saveStatus, lastSaved, cells, setPack, setValue, flush, cellAt, cellInput, lineFig, dealerCompleted, canAdminEdit, adminMode, adminSaving, adminError, enterAdminMode, cancelAdminMode, adminChanges, adminSave }),
    [detail, mode, packMode, packColumns, packIds, editable, saving, saveStatus, lastSaved, cells, setPack, setValue, flush, cellAt, cellInput, lineFig, dealerCompleted, canAdminEdit, adminMode, adminSaving, adminError, enterAdminMode, cancelAdminMode, adminChanges, adminSave],
  );

  return <Ctx.Provider value={value}><DealerMarkerScope tags={detail.dealerTags}>{children}</DealerMarkerScope></Ctx.Provider>;
}

export function usePlanEdit(): PlanEditContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("usePlanEdit must be used within a PlanEditProvider");
  return ctx;
}

export { isQuantityMode };
