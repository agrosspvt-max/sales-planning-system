"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/api-client";
import { isQuantityMode, type PlanningMode } from "@/lib/calc";
import { AfterLeavingSave, rereadPlan, writeSavedPlan } from "./leaving-saves";
import { useAutosaveMap } from "./use-autosave-map";
import type { AdminChange } from "./admin-edit-ui";
import type { MonthlyData } from "./types";

/**
 * Shared live state for a plan's Monthly Planning workspace — the monthly analogue of
 * PlanEditProvider. Dealer Monthly Plan edits here; Monthly Product Plan and Monthly Dealer
 * Summary read the same live cells and recompute instantly. Autosave reuses the existing
 * /monthly endpoint (no business-logic change).
 */

interface Cell {
  plan: number;
  sale: number;
}
type ValueMap = Record<string, Cell>; // key: planLineId|monthId
const cellKey = (planLineId: string, monthId: string) => `${planLineId}|${monthId}`;

/** The editable numbers of a loaded monthly plan. */
function monthlyValues(data: MonthlyData): ValueMap {
  const map: ValueMap = {};
  for (const d of data.dealers) {
    for (const p of d.products) {
      for (const m of data.months) {
        const e = p.monthly[m.id] ?? { plan: 0, sale: 0 };
        map[cellKey(p.planLineId, m.id)] = { plan: e.plan, sale: e.sale };
      }
    }
  }
  return map;
}

/** The monthly plan save response: the entries exactly as stored, and the completion of every dealer they belong to. */
export interface SaveMonthlyResponse {
  entries?: { planLineId: string; seasonMonthId: string; planQty: number; planValue: number | null }[];
  dealers?: { dealerId: string; completed: boolean }[];
}

/** The cached monthly plan after a successful save: the stored plan numbers (in the plan's own unit) and dealer completion. Actual sales never change here. */
export function applySavedMonthly<D extends MonthlyData>(data: D, saved: SaveMonthlyResponse): D {
  const quantity = isQuantityMode(data.monthlyMode);
  const plans = new Map(saved.entries?.map((e) => [cellKey(e.planLineId, e.seasonMonthId), quantity ? e.planQty : e.planValue ?? 0]));
  const completed = new Map(saved.dealers?.map((d) => [d.dealerId, d.completed]));
  return {
    ...data,
    dealers: data.dealers.map((d) => ({
      ...d,
      completed: completed.get(d.dealerId) ?? d.completed,
      products: d.products.map((p) => {
        const months = data.months.filter((m) => plans.has(cellKey(p.planLineId, m.id)));
        if (months.length === 0) return p;
        const monthly = { ...p.monthly };
        for (const m of months) monthly[m.id] = { ...(monthly[m.id] ?? { sale: 0, saleAmount: 0 }), plan: plans.get(cellKey(p.planLineId, m.id))! };
        return { ...p, monthly };
      }),
    })),
  };
}

export interface MonthlyEditContextValue {
  planId: string;
  /** The first-class Monthly Plan id (present only in the Monthly Plan workspace, not legacy). */
  monthlyPlanId?: string;
  data: MonthlyData;
  monthlyMode: PlanningMode;
  qtyMode: boolean;
  values: ValueMap;
  saving: boolean;
  /** Autosave status: the last save failed (edits kept, still pending) / how many cells are not confirmed yet. */
  saveStatus: { failed: boolean; error: string | null; pending: number };
  cellFor: (planLineId: string, monthId: string) => Cell;
  monthEditable: (monthId: string) => boolean;
  setCell: (planLineId: string, monthId: string, field: "plan" | "sale", n: number) => void;
  flush: () => Promise<void>;
  // --- Admin Edit Mode ---
  canAdminEdit: boolean;
  adminMode: boolean;
  adminSaving: boolean;
  adminError: string | null;
  enterAdminMode: () => void;
  cancelAdminMode: () => void;
  adminChanges: () => AdminChange[];
  adminSave: (reason: string) => Promise<void>;
  /** Shared open-state for the "Additional Products" section, so a mobile FAB / action bar can
   *  open it and auto-scroll to it without the user hunting at the bottom of the page. */
  additionalOpen: boolean;
  setAdditionalOpen: (open: boolean) => void;
}

const Ctx = createContext<MonthlyEditContextValue | null>(null);

interface MonthlyEditProviderProps {
  planId: string;
  monthlyPlanId?: string;
  data: MonthlyData;
  /**
   * Where to persist monthly entries. Defaults to the seasonal-plan monthly endpoint (legacy
   * all-months view); the first-class Monthly Plan passes its own PATCH endpoint so the same
   * provider drives both without duplication.
   */
  saveUrl?: string;
  /** Query key refetched after each save so derived completion (progress bar / ticks) updates. */
  invalidateKey?: readonly unknown[];
  children: React.ReactNode;
}

export function MonthlyEditProvider({ saveUrl, ...props }: MonthlyEditProviderProps) {
  const persistUrl = saveUrl ?? `/api/planning/season-plans/${props.planId}/monthly`;
  return <AfterLeavingSave saveKey={persistUrl}><MonthlyEditor {...props} persistUrl={persistUrl} /></AfterLeavingSave>;
}

function MonthlyEditor({ planId, monthlyPlanId, data, persistUrl, invalidateKey, children }: Omit<MonthlyEditProviderProps, "saveUrl"> & { persistUrl: string }) {
  const qtyMode = isQuantityMode(data.monthlyMode);
  const qc = useQueryClient();

  // Admin Edit Mode (Super Admin correcting an APPROVED monthly plan) — only for the first-class
  // Monthly Plan workspace (which has a monthlyPlanId + a dedicated admin endpoint). Staged in an overlay.
  const canAdminEdit = !!data.canAdminEdit && !!monthlyPlanId;
  const [adminMode, setAdminMode] = useState(false);
  const [adminEdits, setAdminEdits] = useState<ValueMap>({});
  const [adminSaving, setAdminSaving] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const initial = useMemo<ValueMap>(() => monthlyValues(data), [data]);

  // Seed the editable grid ONCE per plan identity so a refetch (triggered after a save to
  // refresh completion) never wipes in-progress edits — the same pattern as PlanEditProvider.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const seed = useMemo(() => initial, [planId]);

  const editableByMonth = useMemo(() => new Map(data.months.map((m) => [m.id, m.editable])), [data.months]);
  const monthEditable = useCallback((monthId: string) => data.canEdit && (editableByMonth.get(monthId) ?? false), [data.canEdit, editableByMonth]);

  // planLineId -> { dealerName, productName } for the review dialog and the not-saved notice.
  const lineMeta = useMemo(() => {
    const m = new Map<string, { dealerName: string; productName: string }>();
    for (const d of data.dealers) for (const p of d.products) m.set(p.planLineId, { dealerName: d.dealerName, productName: p.productName });
    return m;
  }, [data.dealers]);

  // Persist dirty entries through the existing /monthly endpoint (mode-aware payload).
  const persist = useCallback(
    async (keys: string[], snapshot: ValueMap) => {
      const entries = keys.map((k) => {
        const [lineId, mId] = k.split("|");
        const v = snapshot[k] ?? { plan: 0, sale: 0 };
        return qtyMode
          ? { planLineId: lineId, seasonMonthId: mId, planQty: v.plan, saleQty: v.sale }
          : { planLineId: lineId, seasonMonthId: mId, mode: data.monthlyMode, planValue: v.plan, saleValue: v.sale };
      });
      const res = await api.patch<SaveMonthlyResponse>(persistUrl, { entries });
      // The cached plan gets the stored numbers at once — the grid is seeded from it the next time the plan is opened — and is then read again for the
      // derived figures (progress bar / dropdown ticks / submit gate). Safe: the editable grid is seeded per plan identity, so neither wipes edits.
      if (invalidateKey) await writeSavedPlan<MonthlyData>(qc, invalidateKey, (cached) => applySavedMonthly(cached, res), { reread: true });
    },
    [qtyMode, data.monthlyMode, persistUrl, invalidateKey, qc],
  );

  const { values, saving, failed: saveFailed, error: saveError, pending: savePending, update, flush, adopt } = useAutosaveMap<Cell>(seed, persist, {
    saveKey: persistUrl,
    title: ["Monthly Plan", data.officerName, data.monthName ?? data.seasonName].filter(Boolean).join(" · "),
    describe: (k, cell) => {
      const [lineId, mId] = k.split("|");
      const meta = lineMeta.get(lineId);
      return `${[meta?.dealerName, meta?.productName, data.months.find((m) => m.id === mId)?.name].filter(Boolean).join(" · ")}: ${initial[k]?.plan ?? 0} → ${cell.plan}`;
    },
    canEdit: (k) => monthEditable(k.split("|")[1]),
    reread: () => rereadPlan(qc, invalidateKey ?? ["monthly", planId]),
  });

  const setCell = useCallback(
    (planLineId: string, monthId: string, field: "plan" | "sale", n: number) => {
      const k = cellKey(planLineId, monthId);
      if (adminMode) {
        // Admin Edit only touches the PLAN input (never actual "sale", which is imported).
        if (field !== "plan") return;
        setAdminEdits((prev) => {
          const cur = prev[k] ?? initial[k] ?? { plan: 0, sale: 0 };
          return { ...prev, [k]: { ...cur, plan: n } };
        });
        return;
      }
      if (!monthEditable(monthId)) return;
      const cur = values[k] ?? { plan: 0, sale: 0 };
      update(k, { ...cur, [field]: n });
    },
    [adminMode, monthEditable, values, update, initial],
  );

  const cellFor = useCallback(
    (planLineId: string, monthId: string): Cell => {
      const k = cellKey(planLineId, monthId);
      if (adminMode) return adminEdits[k] ?? initial[k] ?? { plan: 0, sale: 0 };
      return values[k] ?? { plan: 0, sale: 0 };
    },
    [adminMode, adminEdits, values, initial],
  );

  const [additionalOpen, setAdditionalOpen] = useState(false);

  const enterAdminMode = useCallback(() => { setAdminEdits(initial); setAdminError(null); setAdminMode(true); }, [initial]);
  const cancelAdminMode = useCallback(() => { setAdminMode(false); setAdminEdits({}); setAdminError(null); }, []);

  const adminChanges = useCallback((): AdminChange[] => {
    const out: AdminChange[] = [];
    for (const k of Object.keys(initial)) {
      const base = initial[k];
      const cur = adminEdits[k] ?? base;
      if (base.plan === cur.plan) continue;
      const [lineId, mId] = k.split("|");
      const meta = lineMeta.get(lineId);
      const monthName = data.months.find((m) => m.id === mId)?.name ?? "";
      out.push({ dealerName: meta?.dealerName ?? "", productName: meta?.productName ?? "", fieldName: `Monthly Plan${monthName ? ` (${monthName})` : ""}`, oldValue: base.plan, newValue: cur.plan });
    }
    return out;
  }, [initial, adminEdits, lineMeta, data.months]);

  const adminSave = useCallback(async (reason: string) => {
    const entries: { planLineId: string; seasonMonthId: string; planQty?: number; mode?: string; planValue?: number }[] = [];
    const changed: ValueMap = {};
    for (const k of Object.keys(initial)) {
      const base = initial[k];
      const cur = adminEdits[k] ?? base;
      if (base.plan === cur.plan) continue;
      const [lineId, mId] = k.split("|");
      changed[k] = cur;
      entries.push(qtyMode ? { planLineId: lineId, seasonMonthId: mId, planQty: cur.plan } : { planLineId: lineId, seasonMonthId: mId, mode: data.monthlyMode, planValue: cur.plan });
    }
    setAdminSaving(true);
    setAdminError(null);
    try {
      await api.post(`/api/planning/monthly-plans/${monthlyPlanId}/admin-edit`, { entries, reason });
      qc.invalidateQueries({ queryKey: ["group-product-plan"] });
      // The open grid keeps its own numbers: give it the ones just stored. Edit mode ends after the re-read, so the next edit starts from the new plan.
      adopt(changed);
      const fresh = invalidateKey && await rereadPlan<MonthlyData>(qc, invalidateKey);
      if (fresh) adopt(monthlyValues(fresh));
      setAdminMode(false);
      setAdminEdits({});
    } catch (e) {
      setAdminError((e as Error).message);
      throw e;
    } finally {
      setAdminSaving(false);
    }
  }, [initial, adminEdits, qtyMode, data.monthlyMode, monthlyPlanId, invalidateKey, qc, adopt]);

  const saveStatus = useMemo(() => ({ failed: saveFailed, error: saveError, pending: savePending }), [saveFailed, saveError, savePending]);
  const value = useMemo<MonthlyEditContextValue>(
    () => ({ planId, monthlyPlanId, data, monthlyMode: data.monthlyMode, qtyMode, values, saving, saveStatus, cellFor, monthEditable, setCell, flush, additionalOpen, setAdditionalOpen, canAdminEdit, adminMode, adminSaving, adminError, enterAdminMode, cancelAdminMode, adminChanges, adminSave }),
    [planId, monthlyPlanId, data, qtyMode, values, saving, saveStatus, cellFor, monthEditable, setCell, flush, additionalOpen, canAdminEdit, adminMode, adminSaving, adminError, enterAdminMode, cancelAdminMode, adminChanges, adminSave],
  );

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useMonthlyEdit(): MonthlyEditContextValue {
  const ctx = useContext(Ctx);
  if (!ctx) throw new Error("useMonthlyEdit must be used within a MonthlyEditProvider");
  return ctx;
}

/** Convenience hook to fetch MonthlyData (shared query key) for the workspace shell. */
export function useMonthlyData(planId: string) {
  return useQuery<MonthlyData>({
    queryKey: ["monthly", planId],
    queryFn: () => api.get(`/api/planning/season-plans/${planId}/monthly`),
  });
}
