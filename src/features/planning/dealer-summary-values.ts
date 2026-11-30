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
  return rows.map((row) => ({
    ...row,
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
  }));
}
