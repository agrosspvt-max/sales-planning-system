import type { Dispatch, SetStateAction } from "react";
import type { DealerSummarySort } from "./dealer-financial-summary-table";
import type { DealerSalesComparison } from "./group-plan-export";
import type { PlanViewScope, ProductPlanView } from "./product-plan-views";

/**
 * Territory Plan filters live on the page (GroupPlanPage), not inside each view, so they survive the
 * Territory Sales ↔ Territory Recovery flip and the tab switches: a view that is rebuilt reads the
 * same values back instead of starting from its defaults.
 */
type Bucket = "approved" | "submitted" | "draft";

export interface SalesFilters {
  buckets: Bucket[];
  includeUnplanned: boolean;
  categoryFilter: string;
  seasonMetrics: "approved" | "filters";
  productView: ProductPlanView;
  planViewScope: PlanViewScope;
  dealerSort: DealerSummarySort;
  salesComparison: DealerSalesComparison;
  planDealerId: string;
}

export const DEFAULT_SALES_FILTERS: SalesFilters = {
  buckets: ["approved"], includeUnplanned: false, categoryFilter: "", seasonMetrics: "approved",
  productView: "product", planViewScope: "both", dealerSort: { key: "dealer", tagsFirst: true },
  salesComparison: "actual", planDealerId: "",
};

export interface RecoveryFilters {
  /** The month picked inside the season, remembered for the period it was picked in. */
  monthSelection: { scope: string; id: string };
  view: "month" | "week";
  weekNo: number;
  buckets: Bucket[];
  includeUnplanned: boolean;
}

export const DEFAULT_RECOVERY_FILTERS: RecoveryFilters = {
  monthSelection: { scope: "", id: "" }, view: "month", weekNo: 1,
  buckets: ["approved", "submitted", "draft"], includeUnplanned: false,
};

/**
 * One field of a lifted filter object, as a `[value, setValue]` pair that behaves like `useState`
 * (the setter also accepts an updater function). Not a hook: it only reads and writes the parent state.
 */
export function liftedField<T extends object, K extends keyof T>(
  state: T, setState: Dispatch<SetStateAction<T>>, key: K,
): [T[K], Dispatch<SetStateAction<T[K]>>] {
  const set: Dispatch<SetStateAction<T[K]>> = (next) => setState((current) => {
    const value = typeof next === "function" ? (next as (previous: T[K]) => T[K])(current[key]) : next;
    return Object.is(value, current[key]) ? current : { ...current, [key]: value };
  });
  return [state[key], set];
}

/** The Recovery Quality State for the Territory selection: one State, or "" (all) for several. */
export const qualityStateFor = (stateIds: readonly string[]) => (stateIds.length === 1 ? stateIds[0]! : "");

/** The Territory States for a State chosen in Recovery Quality: that State, or every State the viewer may pick ("" = all). */
export const territoryStatesFor = (qualityState: string, allStateIds: readonly string[], homeState: string) =>
  qualityState ? [qualityState] : allStateIds.length ? [...allStateIds] : [homeState];
