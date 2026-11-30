"use client";
import { useMemo, useState } from "react";
import { DealerFinancialSummaryTable } from "./dealer-financial-summary-table";
import { useMonthlyEdit } from "./monthly-edit-context";
import {
  MonthFilter,
  defaultMonthFilter,
  resolveFilteredMonths,
  type MonthFilterState,
} from "./month-filter";
import { monthlyDealerSummaryRows } from "./monthly-dealer-summary-values";

/** Same Season / Month / Range layouts as Territory Dealer Summary, with live monthly plan inputs. */
export function MonthlyDealerSummary() {
  const { data, monthlyPlanId, cellFor } = useMonthlyEdit();
  const months = data.summaryMonths ?? data.months;
  const [filter, setFilter] = useState<MonthFilterState>(() =>
    monthlyPlanId
      ? {
          ...defaultMonthFilter(months),
          mode: "selected",
          selectedIds: data.months.map((month) => month.id),
        }
      : defaultMonthFilter(months),
  );
  const monthIds = useMemo(() => resolveFilteredMonths(months, filter), [months, filter]);
  const layout =
    filter.mode === "season"
      ? "season"
      : filter.mode === "selected" && monthIds.length === 1
        ? "month"
        : "range";
  const rows = useMemo(
    () => monthlyDealerSummaryRows(data, monthIds, cellFor),
    [data, monthIds, cellFor],
  );
  return (
    <div className="space-y-3">
      <MonthFilter months={months} state={filter} onChange={setFilter} />
      {layout === "month" && (
        <p className="text-xs text-muted-foreground">
          Season pending is the opening balance: seasonal target less actuals through the previous
          month’s last date.
        </p>
      )}
      <DealerFinancialSummaryTable rows={rows} layout={layout} externalScroll />
    </div>
  );
}
