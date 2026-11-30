import type { GroupProductPlan } from "./group-plan.server";
import type { DealerProductFinancialRow } from "./group-dealer-summary";

type CompactRow = [number, number, number, number, number, number, number, boolean | null, string | null, DealerProductFinancialRow["actualUnits"] | null];
export interface CompactFinancials {
  target: "dealerProducts" | "creditDealerProducts";
  dealers: { dealerId: string; name: string }[];
  products: { productId: string; productName: string; nbvPercent: number }[];
  values: CompactRow[];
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
  for (const row of rows) {
    if (!dealers.has(row.dealerId)) { dealers.set(row.dealerId,payload.dealers.length); payload.dealers.push({dealerId:row.dealerId,name:row.name}); }
    const productKey = `${row.productId}:${row.nbvPercent}`;
    if (!products.has(productKey)) { products.set(productKey,payload.products.length); payload.products.push({productId:row.productId,productName:row.productName,nbvPercent:row.nbvPercent}); }
    payload.values.push([dealers.get(row.dealerId)!,products.get(productKey)!,row.planAmount,row.planNbv,row.actualQty,row.actualAmount,row.actualNbv,row.nbvPending ?? null,row.reviewNotice ?? null,row.actualUnits ?? null]);
  }
  return {...report,dealerProducts:undefined,creditDealerProducts:undefined,financialRows:payload};
}
export function decodeGroupReport(report: GroupReportWire): GroupProductPlan {
  const payload=report.financialRows;
  if (!payload) return report;
  const rows = payload.values.map(([dealer,product,planAmount,planNbv,actualQty,actualAmount,actualNbv,nbvPending,reviewNotice,actualUnits]):DealerProductFinancialRow => ({
    ...payload.dealers[dealer],...payload.products[product],planAmount,planNbv,actualQty,actualAmount,actualNbv,
    ...(nbvPending === null ? {} : {nbvPending}),...(reviewNotice === null ? {} : {reviewNotice}),...(actualUnits === null ? {} : {actualUnits}),
  }));
  const result={...report,[payload.target]:rows};delete result.financialRows;return result;
}
