import type { DealerProductFinancialRow } from "./group-dealer-summary";
export const durationColumns = ["Season Qty", "Planned (All Months)", "Remaining", "Season Sales", "Pending", "Duration Plan", "Duration Sales", "Pending (Duration)", "Planned Amount", "Planned NBV", "Actual Amount"];
export function durationValues(row: DealerProductFinancialRow) {
  const target = row.seasonQty ?? 0, planned = row.plannedAllMonths ?? 0, sold = row.seasonSales ?? 0, plan = row.planQty ?? 0;
  return [target, planned, target - planned, sold, target - sold, plan, row.actualQty, plan - row.actualQty, row.planAmount, row.planNbv, row.actualAmount];
}

export function durationReview(row: DealerProductFinancialRow, index: number) {
  return ([3,4].includes(index) && (row.seasonUnits?.length ?? 0) > 1 || [6,7].includes(index) && (row.actualUnits?.length ?? 0) > 1) ? "Mixed units" : undefined;
}
