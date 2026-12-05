import type { GroupProductPlan } from "./group-plan.server";
import type { DealerProductFinancialRow } from "./group-dealer-summary";

type CompactRow = [number, number, number, number, number, number, number, boolean | null, string | null, DealerProductFinancialRow["actualUnits"] | null];
export interface CompactFinancials {
  target: "dealerProducts" | "creditDealerProducts";
  dealers: { dealerId: string; name: string }[];
  products: { productId: string; productName: string; nbvPercent: number }[];
  values: CompactRow[];
  summary?: [number,number,number,number,number,number,boolean][];
  planView?: [
    approvedSeasonProduct: boolean, seasonSales: number, seasonSalesAmount: number,
    seasonUnits: DealerProductFinancialRow["seasonUnits"] | null, periodPlan: DealerProductFinancialRow["productPeriodPlan"] | null,
  ][];
  productBaseline?: [seasonQty: number, seasonAmount: number, allMonthsQty: number, allMonthsAmount: number][];
}
export type GroupReportWire = Omit<GroupProductPlan,"dealerProducts"|"creditDealerProducts"> & {
  dealerProducts?: DealerProductFinancialRow[];
  creditDealerProducts?: DealerProductFinancialRow[];
  financialRows?: CompactFinancials;
};
/** Dictionary encoding avoids repeating dealer/product identities across a large state/year matrix. */
export function encodeGroupReport(report: GroupProductPlan): GroupReportWire {
  if (report.filter.dealerPlan) return report;
  const target = report.filter.groupBy === "dealer" ? "dealerProducts" : "creditDealerProducts";
  const rows = report[target] ?? [];
  const dealers = new Map<string,number>(),products = new Map<string,number>();
  const payload:CompactFinancials = {target,dealers:[],products:[],values:[]};
  if (report.filter.dealerSummary) payload.summary=[];
  else if (target === "creditDealerProducts") payload.productBaseline = [];
  if (report.filter.productView === "plan" && target === "creditDealerProducts") payload.planView = [];
  for (const row of rows) {
    if (!dealers.has(row.dealerId)) { dealers.set(row.dealerId,payload.dealers.length); payload.dealers.push({dealerId:row.dealerId,name:row.name}); }
    const productKey = `${row.productId}:${row.nbvPercent}`;
    if (!products.has(productKey)) { products.set(productKey,payload.products.length); payload.products.push({productId:row.productId,productName:row.productName,nbvPercent:row.nbvPercent}); }
    payload.summary?.push([row.seasonAmount??0,row.seasonNbv??0,row.plannedAllMonthsAmount??0,row.plannedAllMonthsNbv??0,row.openingActualAmount??0,row.openingActualNbv??0,!!row.openingNbvPending]);
    payload.planView?.push([!!row.approvedSeasonProduct, row.seasonSales ?? 0, row.seasonSalesAmount ?? 0, row.seasonUnits ?? null, row.productPeriodPlan ?? null]);
    payload.productBaseline?.push([row.seasonQty ?? 0, row.seasonAmount ?? 0, row.plannedAllMonths ?? 0, row.plannedAllMonthsAmount ?? 0]);
    payload.values.push([dealers.get(row.dealerId)!,products.get(productKey)!,row.planAmount,row.planNbv,row.actualQty,row.actualAmount,row.actualNbv,row.nbvPending ?? null,row.reviewNotice ?? null,row.actualUnits ?? null]);
  }
  return {...report,dealerProducts:undefined,creditDealerProducts:undefined,financialRows:payload};
}
export function decodeGroupReport(report: GroupReportWire): GroupProductPlan {
  const payload=report.financialRows;
  if (!payload) return report;
  const rows = payload.values.map(([dealer,product,planAmount,planNbv,actualQty,actualAmount,actualNbv,nbvPending,reviewNotice,actualUnits],index):DealerProductFinancialRow => ({
    ...(payload.summary ? {seasonAmount:payload.summary[index][0],seasonNbv:payload.summary[index][1],plannedAllMonthsAmount:payload.summary[index][2],plannedAllMonthsNbv:payload.summary[index][3],openingActualAmount:payload.summary[index][4],openingActualNbv:payload.summary[index][5],openingNbvPending:payload.summary[index][6]} : {}),
    ...(payload.productBaseline ? {
      seasonQty: payload.productBaseline[index][0],
      seasonAmount: payload.productBaseline[index][1],
      plannedAllMonths: payload.productBaseline[index][2],
      plannedAllMonthsAmount: payload.productBaseline[index][3],
    } : {}),
    ...(payload.planView ? {
      approvedSeasonProduct: payload.planView[index][0],
      seasonSales: payload.planView[index][1],
      seasonSalesAmount: payload.planView[index][2],
      seasonUnits: payload.planView[index][3] ?? undefined,
      productPeriodPlan: payload.planView[index][4] ?? undefined,
    } : {}),
    ...payload.dealers[dealer],...payload.products[product],planAmount,planNbv,actualQty,actualAmount,actualNbv,
    ...(nbvPending === null ? {} : {nbvPending}),...(reviewNotice === null ? {} : {reviewNotice}),...(actualUnits === null ? {} : {actualUnits}),
  }));
  const result={...report,[payload.target]:rows};delete result.financialRows;return result;
}
