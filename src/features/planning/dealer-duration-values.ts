import type { DealerProductFinancialRow } from "./group-dealer-summary";
import type { LabelKey } from "@/features/labels/labels";
/** Dealer Plan columns: editable in Labels (Territory Plan); `label` is the default wording. */
export const durationColumns: { label: string; labelKey: LabelKey }[] = [
  { label: "Season Qty", labelKey: "territory.dealerPlan.seasonQty" },
  { label: "Planned (All Months)", labelKey: "territory.dealerPlan.plannedAllMonths" },
  { label: "Remaining", labelKey: "territory.dealerPlan.remaining" },
  { label: "Season Sales", labelKey: "territory.dealerPlan.seasonSales" },
  { label: "Pending", labelKey: "territory.dealerPlan.pending" },
  { label: "Duration Plan", labelKey: "territory.dealerPlan.durationPlan" },
  { label: "Duration Sales", labelKey: "territory.dealerPlan.durationSales" },
  { label: "Pending (Duration)", labelKey: "territory.dealerPlan.pendingDuration" },
  { label: "Planned Amount", labelKey: "territory.dealerPlan.plannedAmount" },
  { label: "Planned NBV", labelKey: "territory.dealerPlan.plannedNbv" },
  { label: "Actual Amount", labelKey: "territory.dealerPlan.actualAmount" },
];
export function durationValues(row: DealerProductFinancialRow) {
  const target = row.seasonQty ?? 0, planned = row.plannedAllMonths ?? 0, sold = row.seasonSales ?? 0, plan = row.planQty ?? 0;
  return [target, planned, target - planned, sold, target - sold, plan, row.actualQty, plan - row.actualQty, row.planAmount, row.planNbv, row.actualAmount];
}

export function durationReview(row: DealerProductFinancialRow, index: number) {
  return ([3,4].includes(index) && (row.seasonUnits?.length ?? 0) > 1 || [6,7].includes(index) && (row.actualUnits?.length ?? 0) > 1) ? "Mixed units" : undefined;
}
