import type * as XLSX from "xlsx";
import { achievement } from "@/lib/calc";
import type { DealerFinancialRow } from "./dealer-financial-summary-table";
import type { GroupProductRow } from "./group-plan.server";
import type { ProductCreditSummary } from "./product-credit-summary";
import { proportionalCreditTotals, type DealerCreditAdjustment } from "./dealer-credit-adjustments";
import { sumSalesMeasures } from "./dealer-sales-breakdown";

type Format = "quantity" | "currency" | "percent";
interface PlanColumn<Row> {
  key: string;
  label: string;
  format: Format;
  value: (row: Row) => number;
}

type ProductFigures = Pick<GroupProductRow,
  "seasonQty" | "plannedAllMonths" | "remaining" | "seasonSales" | "pendingSales" |
  "seasonAmount" | "plannedAllMonthsAmount" | "remainingAmount" | "seasonSalesAmount" |
  "pendingAmount" | "total" | "actual" | "nbvPending" | "seasonSalesUnits" | "periodSalesUnits">;

interface ProductColumn extends PlanColumn<ProductFigures> {
  title: string;
  sectionStart?: boolean;
  comparison?: boolean;
  muted?: boolean;
  optionalAmount?: boolean;
}

const productPlanColumns: ProductColumn[] = [
  { key: "seasonQty", label: "Season Qty", title: "Total seasonal quantity planned", format: "quantity", value: (r) => r.seasonQty, sectionStart: true },
  { key: "seasonAmount", label: "Season Amt", title: "Amount for Season Qty", format: "currency", value: (r) => r.seasonAmount, optionalAmount: true },
  { key: "plannedAllMonths", label: "Planned (All Mo.)", title: "Quantity distributed into monthly plans across all months", format: "quantity", value: (r) => r.plannedAllMonths },
  { key: "plannedAllMonthsAmount", label: "Planned Amt", title: "Amount for Planned (All Months)", format: "currency", value: (r) => r.plannedAllMonthsAmount, optionalAmount: true },
  { key: "remaining", label: "Remaining", title: "Planned (All Months) − Season Qty", format: "quantity", value: (r) => r.remaining, comparison: true },
  { key: "remainingAmount", label: "Remaining Amt", title: "Planned Amount − Season Amount", format: "currency", value: (r) => r.remainingAmount, optionalAmount: true, comparison: true },
  { key: "seasonSales", label: "Season Sales", title: "Actual sales quantity for the complete season", format: "quantity", value: (r) => r.seasonSales },
  { key: "seasonSalesAmount", label: "Sales Amt", title: "Amount for Season Sales", format: "currency", value: (r) => r.seasonSalesAmount, optionalAmount: true },
  { key: "pendingSales", label: "Pending", title: "Season Sales − Season Qty", format: "quantity", value: (r) => r.pendingSales, comparison: true },
  { key: "pendingAmount", label: "Pending Amt", title: "Sales Amount − Season Amount", format: "currency", value: (r) => r.pendingAmount, optionalAmount: true, comparison: true },
  { key: "periodPlan", label: "Period Plan", title: "Plan for the selected period", format: "quantity", value: (r) => r.total.qty, sectionStart: true },
  { key: "periodSold", label: "Period Sold", title: "Sold in the selected period", format: "quantity", value: (r) => r.actual.qty },
  { key: "planAmount", label: "Plan Amt", title: "Planned Amount for the selected period", format: "currency", value: (r) => r.total.amount, sectionStart: true },
  { key: "planNbv", label: "Plan NBV", title: "Planned NBV for the selected period", format: "currency", value: (r) => r.total.nbv },
  { key: "actualAmount", label: "Act. Amt", title: "Actual Amount for the selected period", format: "currency", value: (r) => r.actual.amount, muted: true },
  { key: "actualNbv", label: "Act. NBV", title: "Actual NBV for the selected period", format: "currency", value: (r) => r.actual.nbv, muted: true },
];

export function getProductPlanColumns(showAmounts: boolean) {
  return productPlanColumns.filter((column) => showAmounts || !column.optionalAmount);
}

export function productColumnReview(row: Pick<ProductFigures, "nbvPending" | "seasonSalesUnits" | "periodSalesUnits">, key: string): string | undefined {
  if (key === "actualNbv" && row.nbvPending) return "Pending";
  const units = key === "periodSold" ? row.periodSalesUnits : ["seasonSales", "pendingSales"].includes(key) ? row.seasonSalesUnits : undefined;
  if ((units?.length ?? 0) > 1) return "Mixed units";
}

export function productColumnTotals(rows: readonly ProductFigures[], columns: readonly ProductColumn[]) {
  return columns.map((column) => rows.reduce((total, row) => total + column.value(row), 0));
}

type DealerFigures = Omit<DealerFinancialRow,"dealerId"|"name">;
export type DealerSummaryLayout = "legacy" | "season" | "month" | "range";
export const dealerPlanColumns: (PlanColumn<DealerFigures> & { available?: (row: DealerFigures) => boolean })[] = [
  { key: "planAmount", label: "Monthly Plan", format: "currency", value: (r) => r.planAmount },
  { key: "planNbv", label: "Planned NBV", format: "currency", value: (r) => r.planNbv },
  { key: "actualAmount", label: "Actual Sales", format: "currency", value: (r) => r.actualAmount, available: (r) => r.actualSalesAvailable !== false },
  { key: "actualNbv", label: "Actual NBV", format: "currency", value: (r) => r.actualNbv, available: (r) => r.actualNbvAvailable !== false },
  { key: "salesAchievement", label: "Sales Achv %", format: "percent", value: (r) => achievement(r.actualAmount, r.planAmount), available: (r) => r.actualSalesAvailable !== false },
  { key: "nbvAchievement", label: "NBV Achv %", format: "percent", value: (r) => achievement(r.actualNbv, r.planNbv), available: (r) => r.actualNbvAvailable !== false },
];

export function getDealerSummaryColumns(layout: DealerSummaryLayout = "legacy"): typeof dealerPlanColumns {
  if (layout === "legacy") return dealerPlanColumns;
  const common = dealerPlanColumns.slice(2).map(column=>({...column,
    ...(layout === "season" && column.key === "salesAchievement" ? {value:(r:DealerFigures)=>achievement(r.actualAmount,r.seasonPlanAmount??0)} : {}),
    ...(layout === "season" && column.key === "nbvAchievement" ? {value:(r:DealerFigures)=>achievement(r.actualNbv,r.seasonPlanNbv??0)} : {}),
  }));
  if (layout === "season") return [
    {key:"seasonPlanAmount",label:"Season Sales Plan",format:"currency",value:r=>r.seasonPlanAmount??0},
    {key:"seasonPlanNbv",label:"Season Plan NBV",format:"currency",value:r=>r.seasonPlanNbv??0},
    {key:"allMonthsPlanAmount",label:"All Months Plan",format:"currency",value:r=>r.allMonthsPlanAmount??0},
    {key:"allMonthsPlanNbv",label:"All Months Plan NBV",format:"currency",value:r=>r.allMonthsPlanNbv??0},...common,
  ];
  const plans: typeof dealerPlanColumns = [
    {key:"planAmount",label:layout === "month" ? "This Month Plan" : "Sales Plan",format:"currency",value:r=>r.planAmount},
    {key:"planNbv",label:layout === "month" ? "This Month Plan NBV" : "NBV Plan",format:"currency",value:r=>r.planNbv},
  ];
  return layout === "month" ? [
    {key:"seasonSalesPending",label:"Season Sales Pending",format:"currency",value:r=>(r.seasonPlanAmount??0)-(r.openingBalance?.actualAmount??0),available:r=>r.openingSalesAvailable!==false&&r.openingBalance?.actualSalesAvailable!==false},
    {key:"seasonNbvPending",label:"Season NBV Pending",format:"currency",value:r=>(r.seasonPlanNbv??0)-(r.openingBalance?.actualNbv??0),available:r=>r.openingNbvAvailable!==false&&r.openingBalance?.actualNbvAvailable!==false},
    ...plans,...common,
  ] : [...plans,...common];
}

type DealerTotalRow = DealerFinancialRow & {
  salesBeforeCredits?: number;
  nbvBeforeCredits?: number;
  creditAdjustment?: DealerCreditAdjustment;
};

export function dealerFinancialTotals(rows: readonly DealerTotalRow[]): DealerFigures {
  const totals: DealerFigures = rows.reduce(
    (total, row) => ({
      planAmount: total.planAmount + row.planAmount,
      planNbv: total.planNbv + row.planNbv,
      actualAmount: total.actualAmount + row.actualAmount,
      actualNbv: total.actualNbv + row.actualNbv,
    }),
    { planAmount: 0, planNbv: 0, actualAmount: 0, actualNbv: 0 },
  );
  if (rows.some((row) => row.actualSalesAvailable === false)) totals.actualSalesAvailable = false;
  if (rows.some((row) => row.actualNbvAvailable === false)) totals.actualNbvAvailable = false;
  if (rows.some(row => row.nbvPending)) totals.nbvPending = true;
  // The total has its own sales/NBV base, including credits from zero-sales dealers.
  // Individual dealer rows continue to use each dealer's own proportion.
  if (rows.length && rows.every((row) => row.creditAdjustment && row.salesBeforeCredits !== undefined && row.nbvBeforeCredits !== undefined)) {
    const sum = (values: number[]) => sumSalesMeasures(values.map((value) => ({ quantity: 0, amount: value }))).amount;
    const creditAmount = rows.some((row) => row.creditAdjustment!.creditAmount === null)
      ? null
      : sum(rows.map((row) => row.creditAdjustment!.creditAmount!));
    const adjustment = proportionalCreditTotals(
      rows.reduce((total, row) => total + row.salesBeforeCredits!, 0),
      rows.reduce((total, row) => total + row.nbvBeforeCredits!, 0),
      creditAmount,
    );
    totals.actualSalesAvailable = adjustment.netSales !== null;
    totals.actualNbvAvailable = adjustment.netNbv !== null && !rows.some(row => row.nbvPending);
    if (adjustment.netSales !== null) totals.actualAmount = adjustment.netSales;
    if (adjustment.netNbv !== null) totals.actualNbv = adjustment.netNbv;
  }
  for (const field of ["seasonPlanAmount","seasonPlanNbv","allMonthsPlanAmount","allMonthsPlanNbv"] as const)
    if (rows.some(row=>row[field]!==undefined)) totals[field]=rows.reduce((sum,row)=>sum+(row[field]??0),0);
  if (rows.some(row=>row.openingBalance)) {
    const opening=dealerFinancialTotals(rows.flatMap(row=>row.openingBalance?[row.openingBalance]:[]));
    totals.openingBalance={...opening,dealerId:"total",name:"Total"};
  }
  if (rows.some(row=>row.openingSalesAvailable===false)) totals.openingSalesAvailable=false;
  if (rows.some(row=>row.openingNbvAvailable===false)) totals.openingNbvAvailable=false;
  return totals;
}

const formats: Record<Format, string> = {
  quantity: "#,##0.######",
  currency: '"₹"#,##0.00',
  percent: "0.0%",
};

interface ExportContext {
  group: string;
  season: string;
  period: string;
  officer: string;
  plans: string;
  category: string;
}

type PlanExport = ExportContext & (
  | { view: "dealer"; rows: DealerFinancialRow[]; layout?: DealerSummaryLayout }
  | { view: "product"; rows: (ProductFigures & { productName: string })[]; showAmounts: boolean; baseline: string; creditSummary?: ProductCreditSummary;
      /** Product Plan View Type: first-column heading and the sheet's "View" line (Product View when omitted). */
      rowLabel?: string; viewLabel?: string }
);

export function buildGroupPlanWorkbook(xlsx: typeof XLSX, options: PlanExport) {
  const title = options.view === "dealer" ? "Territory Plan" : "Product Plan";
  const firstColumn = options.view === "dealer" ? "Dealer" : options.rowLabel ?? "Product";
  const context = [
    [`${options.group} — ${title}`],
    ["Season", options.season],
    ["Period", options.period],
    ["Team Member", options.officer],
    ["Included Plans", options.plans],
    ["Category", options.category],
  ];
  if (options.view === "product") {
    context.push(["Season Baseline", options.baseline]);
    if (options.viewLabel) context.push(["View", options.viewLabel]);
  }

  function writeWorkbook(
    columns: readonly { label: string; format: Format }[],
    rows: (string | number)[][],
    totals: (number | string)[],
    financialRows: { label: string; values: (number | string)[] }[] = [],
  ) {
    const headerIndex = context.length + 1;
    const cells = [...context, [], [firstColumn, ...columns.map((column) => column.label)], ...rows, ["Total", ...totals], ...financialRows.map((row) => [row.label, ...row.values])];
    const sheet = xlsx.utils.aoa_to_sheet(cells);
    for (let rowIndex = headerIndex + 1; rowIndex < cells.length; rowIndex++) {
      columns.forEach((column, index) => {
        sheet[xlsx.utils.encode_cell({ r: rowIndex, c: index + 1 })].z = formats[column.format];
      });
    }
    sheet["!cols"] = [
      { wch: options.view === "dealer" ? 65 : 36 },
      ...columns.map((column) => ({ wch: Math.max(column.label.length + 2, 19) })),
    ];
    if (rows.length) {
      sheet["!autofilter"] = {
        ref: xlsx.utils.encode_range({ s: { r: headerIndex, c: 0 }, e: { r: headerIndex + rows.length, c: columns.length } }),
      };
    }
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, sheet, title);
    const fileName = [title, options.group, options.season, options.period].join(" - ").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-");
    return { workbook, fileName: `${fileName}.xlsx` };
  }

  if (options.view === "dealer") {
    const totals = dealerFinancialTotals(options.rows);
    const columns = getDealerSummaryColumns(options.layout);
    return writeWorkbook(columns,
      options.rows.map((row) => [row.name, ...columns.map((column) => column.available?.(row) === false ? row.nbvPending && ["actualNbv", "nbvAchievement"].includes(column.key) ? "Pending" : "—" : column.value(row))]),
      columns.map((column) => column.available?.(totals) === false ? totals.nbvPending && ["actualNbv", "nbvAchievement"].includes(column.key) ? "Pending" : "—" : column.value(totals)));
  }

  const columns = getProductPlanColumns(options.showAmounts);
  const numericTotals = productColumnTotals(options.rows, columns);
  // A grouped view (Category / Plan) also reviews its total against the units of all rows together.
  const reviewRows = options.rowLabel ? [...options.rows, combinedUnits(options.rows)] : options.rows;
  const totals = numericTotals.map((value, index) => reviewRows.some(row => productColumnReview(row, columns[index].key)) ? columns[index].key === "actualNbv" ? "Pending" : "Mixed units" : value);
  const summary = options.creditSummary;
  const financialRows = summary ? [
    { label: "Credit Notes", sales: summary.applied ? summary.creditAmount : null, nbv: summary.applied ? summary.nbvAdjustment : null },
    { label: "Net Sales", sales: summary.netSales, nbv: summary.netNbv },
  ].map((row) => ({ label: row.label, values: columns.map((column, index) => column.key === "actualAmount" ? row.sales ?? "—" : column.key === "actualNbv" ? row.nbv ?? (summary.nbvPending ? "Pending" : "—") : row.label === "Net Sales" ? totals[index] : "") })) : [];
  return writeWorkbook(columns,
    options.rows.map((row) => [row.productName, ...columns.map((column) => productColumnReview(row, column.key) ?? column.value(row))]),
    totals, financialRows);
}

function combinedUnits(rows: readonly ProductFigures[]): Pick<ProductFigures, "nbvPending" | "seasonSalesUnits" | "periodSalesUnits"> {
  const union = (key: "seasonSalesUnits" | "periodSalesUnits") =>
    [...new Map(rows.flatMap((row) => row[key] ?? []).map((unit) => [unit.unit, unit])).values()];
  return { nbvPending: rows.some((row) => row.nbvPending), seasonSalesUnits: union("seasonSalesUnits"), periodSalesUnits: union("periodSalesUnits") };
}

export async function downloadGroupPlan(options: PlanExport) {
  const xlsx = await import("xlsx");
  const { workbook, fileName } = buildGroupPlanWorkbook(xlsx, options);
  xlsx.writeFile(workbook, fileName);
}
