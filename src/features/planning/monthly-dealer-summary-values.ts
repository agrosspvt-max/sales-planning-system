import { figuresForMode, nbv } from "@/lib/calc";
import { isExcludedSalesProduct } from "@/features/tally/sales-reporting-products";
import type { MonthlyData } from "./types";
import type { DealerFinancialRow } from "./dealer-financial-summary-table";

/** Read-only summary: stored sales values, frozen targets and the provider's current live plan cells. */
export function monthlyDealerSummaryRows(
  data: MonthlyData,
  monthIds: string[],
  cellFor: (line: string, month: string) => { plan: number },
): DealerFinancialRow[] {
  const months = data.summaryMonths ?? data.months;
  const liveLines = new Set(
    data.dealers.flatMap((dealer) => dealer.products.map((product) => product.planLineId)),
  );
  const liveMonths = new Set(data.months.map((month) => month.id));
  const before =
    monthIds.length === 1
      ? months
          .slice(
            0,
            months.findIndex((month) => month.id === monthIds[0]),
          )
          .map((month) => month.id)
      : [];
  return (data.summaryDealers ?? data.dealers)
    .map((dealer) => {
      let planAmount = 0,
        planNbv = 0,
        actualAmount = 0,
        actualNbv = 0,
        seasonPlanAmount = 0,
        seasonPlanNbv = 0,
        allMonthsPlanAmount = 0,
        allMonthsPlanNbv = 0,
        openingAmount = 0,
        openingNbv = 0;
      for (const product of dealer.products) {
        if (
          isExcludedSalesProduct(product.productName) ||
          isExcludedSalesProduct(product.effectiveProductName ?? "")
        )
          continue;
        const source = product.monthly;
        const fallback = figuresForMode(
          data.monthlyMode,
          product.target,
          product.rate,
          product.nbvPercent,
        );
        seasonPlanAmount += product.seasonPlanAmount ?? fallback.amount ?? 0;
        seasonPlanNbv += product.seasonPlanNbv ?? fallback.nbv ?? 0;
        for (const month of months) {
          const plan = figuresForMode(
            data.monthlyMode,
            liveMonths.has(month.id) && liveLines.has(product.planLineId)
              ? cellFor(product.planLineId, month.id).plan
              : (source[month.id]?.plan ?? 0),
            product.rate,
            product.nbvPercent,
          );
          allMonthsPlanAmount += plan.amount ?? 0;
          allMonthsPlanNbv += plan.nbv ?? 0;
          const actual = source[month.id]?.saleAmount ?? 0;
          if (monthIds.includes(month.id)) {
            planAmount += plan.amount ?? 0;
            planNbv += plan.nbv ?? 0;
            actualAmount += actual;
            actualNbv += nbv(actual, product.nbvPercent);
          }
          if (before.includes(month.id)) {
            openingAmount += actual;
            openingNbv += nbv(actual, product.nbvPercent);
          }
        }
      }
      return {
        dealerId: dealer.dealerId,
        name: dealer.dealerName,
        planAmount,
        planNbv,
        actualAmount,
        actualNbv,
        seasonPlanAmount,
        seasonPlanNbv,
        allMonthsPlanAmount,
        allMonthsPlanNbv,
        openingBalance: {
          dealerId: dealer.dealerId,
          name: dealer.dealerName,
          planAmount: 0,
          planNbv: 0,
          actualAmount: openingAmount,
          actualNbv: openingNbv,
        },
      };
    })
    .sort((a, b) => b.planAmount - a.planAmount);
}
