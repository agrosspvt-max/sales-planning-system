import {
  summarizeTerritoryDealers,
  type DealerProductFinancialRow,
  type TerritoryDealerSummary,
} from "./group-dealer-summary";
import { dealerCreditAdjustment, type DealerCreditRecord } from "./dealer-credit-adjustments";
import type { Category } from "@/lib/product-category";

/** Opening actuals use the same credit/category policy as the selected period, on a separate cutoff. */
export function dealerSummaryRows(
  products: DealerProductFinancialRow[],
  category: string,
  categories: Category[],
  credits?: DealerCreditRecord[],
  openingCredits?: DealerCreditRecord[],
  openingAvailable = true,
): TerritoryDealerSummary[] {
  const rows = summarizeTerritoryDealers(products, category, categories, credits);
  const opening =
    openingCredits === undefined
      ? []
      : summarizeTerritoryDealers(
          products.map((product) => ({
            ...product,
            actualAmount: product.openingActualAmount ?? 0,
            actualNbv: product.openingActualNbv ?? 0,
            actualQty: 0,
            nbvPending: product.openingNbvPending,
          })),
          category,
          categories,
          openingCredits,
        );
  for (const balance of opening)
    if (!rows.some((row) => row.dealerId === balance.dealerId)) {
      // A dealer visible only because of an earlier credit needs explicit current-period evidence.
      const currentCredit = credits?.find((record) => record.dealerId === balance.dealerId);
      const available = !credits || (!!currentCredit && !currentCredit.unavailable);
      rows.push({
        dealerId: balance.dealerId,
        name: balance.name,
        planAmount: 0,
        planNbv: 0,
        actualAmount: 0,
        actualNbv: 0,
        products: [],
        actualSalesAvailable: available,
        actualNbvAvailable: available,
        ...(credits
          ? {
              salesBeforeCredits: 0,
              nbvBeforeCredits: 0,
              creditAdjustment: dealerCreditAdjustment(
                0,
                0,
                currentCredit ?? { notes: [], unavailable: true },
                !!category,
              ),
            }
          : {}),
      });
    }
  // Planned Sales comparison: only sales of products that were planned count (before dealer credit notes,
  // which are not recorded per product). Season → the season plan's products; Month/Range → products with
  // a monthly plan in the selected months.
  const plannedSales = (products: TerritoryDealerSummary["products"], planned: (product: TerritoryDealerSummary["products"][number]) => number) =>
    products.reduce(
      (sum, product) => planned(product) > 0
        ? { amount: sum.amount + product.actualAmount, nbv: sum.nbv + product.actualNbv }
        : sum,
      { amount: 0, nbv: 0 },
    );
  return rows.map((row) => {
    const season = plannedSales(row.products, (product) => product.seasonAmount ?? 0);
    const period = plannedSales(row.products, (product) => product.planAmount);
    return {
      ...row,
      seasonPlannedSalesAmount: season.amount,
      seasonPlannedSalesNbv: season.nbv,
      periodPlannedSalesAmount: period.amount,
      periodPlannedSalesNbv: period.nbv,
      seasonPlanAmount: row.products.reduce((sum, product) => sum + (product.seasonAmount ?? 0), 0),
      seasonPlanNbv: row.products.reduce((sum, product) => sum + (product.seasonNbv ?? 0), 0),
      allMonthsPlanAmount: row.products.reduce(
        (sum, product) => sum + (product.plannedAllMonthsAmount ?? 0),
        0,
      ),
      allMonthsPlanNbv: row.products.reduce(
        (sum, product) => sum + (product.plannedAllMonthsNbv ?? 0),
        0,
      ),
      openingBalance: opening.find((balance) => balance.dealerId === row.dealerId),
      openingSalesAvailable: openingAvailable,
      openingNbvAvailable: openingAvailable,
    };
  });
}
