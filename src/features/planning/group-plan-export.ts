import type * as XLSX from "xlsx";
import { achievement } from "@/lib/calc";
import type { DealerFinancialRow } from "./dealer-financial-summary-table";
import type { GroupProductRow } from "./group-plan.server";
import type { ProductCreditSummary } from "./product-credit-summary";
import { proportionalCreditTotals, type DealerCreditAdjustment } from "./dealer-credit-adjustments";
import { sumSalesMeasures } from "./dealer-sales-breakdown";
import type { LabelKey } from "@/features/labels/labels";
import { missingPlanViewValue, type ViewFigures } from "./product-plan-views";

type Format = "quantity" | "currency" | "percent";
interface PlanColumn<Row> {
  key: string;
  label: string;
  /** Editable name in Labels (Territory Plan module); `label` is its default wording. */
  labelKey: LabelKey;
  format: Format;
  value: (row: Row) => number;
}

type ProductFigures = Pick<GroupProductRow,
  "seasonQty" | "plannedAllMonths" | "remaining" | "seasonSales" | "pendingSales" |
  "seasonAmount" | "plannedAllMonthsAmount" | "remainingAmount" | "seasonSalesAmount" |
  "pendingAmount" | "total" | "actual" | "nbvPending" | "seasonSalesUnits" | "periodSalesUnits">
  & Pick<ViewFigures, "planFields">;

interface ProductColumn extends PlanColumn<ProductFigures> {
  title: string;
  sectionStart?: boolean;
  comparison?: boolean;
  muted?: boolean;
  optionalAmount?: boolean;
}

const productPlanColumns: ProductColumn[] = [
  { key: "seasonQty", labelKey: "territory.col.seasonQty", label: "Season Qty", title: "Total seasonal quantity planned", format: "quantity", value: (r) => r.seasonQty, sectionStart: true },
  { key: "seasonAmount", labelKey: "territory.col.seasonAmount", label: "Season Amt", title: "Amount for Season Qty", format: "currency", value: (r) => r.seasonAmount, optionalAmount: true },
  { key: "plannedAllMonths", labelKey: "territory.col.plannedAllMonths", label: "Planned (All Mo.)", title: "Quantity distributed into monthly plans across all months", format: "quantity", value: (r) => r.plannedAllMonths },
  { key: "plannedAllMonthsAmount", labelKey: "territory.col.plannedAllMonthsAmount", label: "Planned Amt", title: "Amount for Planned (All Months)", format: "currency", value: (r) => r.plannedAllMonthsAmount, optionalAmount: true },
  { key: "remaining", labelKey: "territory.col.remaining", label: "Remaining", title: "Planned (All Months) − Season Qty", format: "quantity", value: (r) => r.remaining, comparison: true },
  { key: "remainingAmount", labelKey: "territory.col.remainingAmount", label: "Remaining Amt", title: "Planned Amount − Season Amount", format: "currency", value: (r) => r.remainingAmount, optionalAmount: true, comparison: true },
  { key: "seasonSales", labelKey: "territory.col.seasonSales", label: "Season Sales", title: "Actual sales quantity for the complete season", format: "quantity", value: (r) => r.seasonSales },
  { key: "seasonSalesAmount", labelKey: "territory.col.seasonSalesAmount", label: "Sales Amt", title: "Amount for Season Sales", format: "currency", value: (r) => r.seasonSalesAmount, optionalAmount: true },
  { key: "pendingSales", labelKey: "territory.col.pendingSales", label: "Pending", title: "Season Sales − Season Qty", format: "quantity", value: (r) => r.pendingSales, comparison: true },
  { key: "pendingAmount", labelKey: "territory.col.pendingAmount", label: "Pending Amt", title: "Sales Amount − Season Amount", format: "currency", value: (r) => r.pendingAmount, optionalAmount: true, comparison: true },
  { key: "periodPlan", labelKey: "territory.col.periodPlan", label: "Period Plan", title: "Plan for the selected period", format: "quantity", value: (r) => r.total.qty, sectionStart: true },
  { key: "periodSold", labelKey: "territory.col.periodSold", label: "Period Sold", title: "Sold in the selected period", format: "quantity", value: (r) => r.actual.qty },
  { key: "planAmount", labelKey: "territory.col.planAmount", label: "Plan Amt", title: "Planned Amount for the selected period", format: "currency", value: (r) => r.total.amount, sectionStart: true },
  { key: "planNbv", labelKey: "territory.col.planNbv", label: "Plan NBV", title: "Planned NBV for the selected period", format: "currency", value: (r) => r.total.nbv },
  { key: "actualAmount", labelKey: "territory.col.actualAmount", label: "Act. Amt", title: "Actual Amount for the selected period", format: "currency", value: (r) => r.actual.amount, muted: true },
  { key: "actualNbv", labelKey: "territory.col.actualNbv", label: "Act. NBV", title: "Actual NBV for the selected period", format: "currency", value: (r) => r.actual.nbv, muted: true },
];

export function getProductPlanColumns(showAmounts: boolean) {
  return productPlanColumns.filter((column) => showAmounts || !column.optionalAmount);
}

export function productColumnReview(row: Pick<ProductFigures, "nbvPending" | "seasonSalesUnits" | "periodSalesUnits">, key: string): string | undefined {
  if (key === "actualNbv" && row.nbvPending) return "Pending";
  const units = key === "periodSold" ? row.periodSalesUnits : ["seasonSales", "pendingSales"].includes(key) ? row.seasonSalesUnits : undefined;
  if ((units?.length ?? 0) > 1) return "-";
}

export function planViewColumnReview(row: ProductFigures, key: string): string | undefined {
  if (row.planFields && (missingPlanViewValue(row, key) || (key === "actualNbv" && row.nbvPending))) return "—";
  return productColumnReview(row, key);
}

export function productColumnTotals(rows: readonly ProductFigures[], columns: readonly ProductColumn[]) {
  return columns.map((column) => rows.reduce((total, row) => total + column.value(row), 0));
}

type DealerFigures = Omit<DealerFinancialRow,"dealerId"|"name">;
export type DealerSummaryLayout = "legacy" | "season" | "month" | "range";
export const dealerPlanColumns: (PlanColumn<DealerFigures> & { available?: (row: DealerFigures) => boolean })[] = [
  { key: "planAmount", labelKey: "territory.summary.monthlyPlan", label: "Monthly Plan", format: "currency", value: (r) => r.planAmount },
  { key: "planNbv", labelKey: "territory.summary.plannedNbv", label: "Planned NBV", format: "currency", value: (r) => r.planNbv },
  { key: "actualAmount", labelKey: "territory.summary.actualSales", label: "Actual Sales", format: "currency", value: (r) => r.actualAmount, available: (r) => r.actualSalesAvailable !== false },
  { key: "actualNbv", labelKey: "territory.summary.actualNbv", label: "Actual NBV", format: "currency", value: (r) => r.actualNbv, available: (r) => r.actualNbvAvailable !== false },
  { key: "salesAchievement", labelKey: "territory.summary.salesAchv", label: "Sales Achv %", format: "percent", value: (r) => achievement(r.actualAmount, r.planAmount), available: (r) => r.actualSalesAvailable !== false },
  { key: "nbvAchievement", labelKey: "territory.summary.nbvAchv", label: "NBV Achv %", format: "percent", value: (r) => achievement(r.actualNbv, r.planNbv), available: (r) => r.actualNbvAvailable !== false },
];

export type DealerSalesComparison = "actual" | "planned";

export function getDealerSummaryColumns(layout: DealerSummaryLayout = "legacy", comparison: DealerSalesComparison = "actual"): typeof dealerPlanColumns {
  if (layout === "legacy") return dealerPlanColumns;
  const common = dealerPlanColumns.slice(2).map(column=>({...column,
    // Planned Sales: sales of only the planned products ÷ their plan (season plan for Season, the
    // selected months' monthly plan for Month / Range).
    ...(column.key === "salesAchievement" && comparison === "planned" ? {
      value: (r: DealerFigures) => layout === "season"
        ? achievement(r.seasonPlannedSalesAmount ?? 0, r.seasonPlanAmount ?? 0)
        : achievement(r.periodPlannedSalesAmount ?? 0, r.planAmount),
    } : layout === "season" && column.key === "salesAchievement"
      ? { value: (r: DealerFigures) => achievement(r.actualAmount, r.seasonPlanAmount ?? 0) }
      : {}),
    ...(column.key === "nbvAchievement" && comparison === "planned" ? {
      value: (r: DealerFigures) => layout === "season"
        ? achievement(r.seasonPlannedSalesNbv ?? 0, r.seasonPlanNbv ?? 0)
        : achievement(r.periodPlannedSalesNbv ?? 0, r.planNbv),
    } : layout === "season" && column.key === "nbvAchievement"
      ? { value: (r: DealerFigures) => achievement(r.actualNbv, r.seasonPlanNbv ?? 0) }
      : {}),
  }));
  if (layout === "season") return [
    {key:"seasonPlanAmount",labelKey:"territory.summary.seasonSalesPlan",label:"Season Sales Plan",format:"currency",value:r=>r.seasonPlanAmount??0},
    {key:"seasonPlanNbv",labelKey:"territory.summary.seasonPlanNbv",label:"Season Plan NBV",format:"currency",value:r=>r.seasonPlanNbv??0},
    {key:"allMonthsPlanAmount",labelKey:"territory.summary.allMonthsPlan",label:"All Months Plan",format:"currency",value:r=>r.allMonthsPlanAmount??0},
    {key:"allMonthsPlanNbv",labelKey:"territory.summary.allMonthsPlanNbv",label:"All Months Plan NBV",format:"currency",value:r=>r.allMonthsPlanNbv??0},...common,
  ];
  const plans: typeof dealerPlanColumns = [
    {key:"planAmount",labelKey:layout === "month" ? "territory.summary.thisMonthPlan" : "territory.summary.salesPlan",label:layout === "month" ? "This Month Plan" : "Sales Plan",format:"currency",value:r=>r.planAmount},
    {key:"planNbv",labelKey:layout === "month" ? "territory.summary.thisMonthPlanNbv" : "territory.summary.nbvPlan",label:layout === "month" ? "This Month Plan NBV" : "NBV Plan",format:"currency",value:r=>r.planNbv},
  ];
  return layout === "month" ? [
    {key:"seasonSalesPending",labelKey:"territory.summary.seasonSalesPending",label:"Season Sales Pending",format:"currency",value:r=>(r.seasonPlanAmount??0)-(r.openingBalance?.actualAmount??0),available:r=>r.openingSalesAvailable!==false&&r.openingBalance?.actualSalesAvailable!==false},
    {key:"seasonNbvPending",labelKey:"territory.summary.seasonNbvPending",label:"Season NBV Pending",format:"currency",value:r=>(r.seasonPlanNbv??0)-(r.openingBalance?.actualNbv??0),available:r=>r.openingNbvAvailable!==false&&r.openingBalance?.actualNbvAvailable!==false},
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
  for (const field of ["seasonPlanAmount","seasonPlanNbv","allMonthsPlanAmount","allMonthsPlanNbv","seasonPlannedSalesAmount","seasonPlannedSalesNbv","periodPlannedSalesAmount","periodPlannedSalesNbv"] as const)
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

type ExportProductRow = ProductFigures & { productName: string };

type PlanExport = ExportContext & { /** Current Labels wording; defaults are used when omitted. */ label?: (key: LabelKey) => string } & (
  | { view: "dealer"; rows: DealerFinancialRow[]; layout?: DealerSummaryLayout; comparison?: DealerSalesComparison }
  | { view: "product"; rows: (ExportProductRow & { children?: (ProductFigures & { label: string })[] })[]; showAmounts: boolean; baseline: string; creditSummary?: ProductCreditSummary;
      /** Product Plan View Type: first-column heading and the sheet's "View" line (Product View when omitted). */
      rowLabel?: string; viewLabel?: string }
);

export function buildGroupPlanWorkbook(xlsx: typeof XLSX, options: PlanExport) {
  const name = (key: LabelKey, fallback: string) => options.label?.(key) ?? fallback;
  const title = options.view === "dealer" ? "Territory Plan" : name("territory.tab.productPlan", "Product Plan");
  const firstColumn = options.view === "dealer" ? name("territory.summary.dealer", "Dealer") : options.rowLabel ?? name("territory.col.product", "Product");
  const context = [
    [`${options.group} — ${title}`],
    [name("territory.export.season", "Season"), options.season],
    [name("territory.export.period", "Period"), options.period],
    [name("territory.export.teamMember", "Team Member"), options.officer],
    [name("territory.filter.includedPlans", "Plan Type"), options.plans],
    [name("territory.filter.category", "Category"), options.category],
  ];
  if (options.view === "product") {
    context.push([name("territory.section.seasonBaseline", "Season Baseline"), options.baseline]);
    if (options.viewLabel) context.push([name("territory.export.view", "View"), options.viewLabel]);
  }

  function writeWorkbook(
    sourceColumns: readonly { label: string; labelKey: LabelKey; format: Format }[],
    rows: (string | number)[][],
    totals: (number | string)[],
    financialRows: { label: string; values: (number | string)[] }[] = [],
  ) {
    const columns = sourceColumns.map((column) => ({ ...column, label: name(column.labelKey, column.label) }));
    const headerIndex = context.length + 1;
    const cells = [...context, [], [firstColumn, ...columns.map((column) => column.label)], ...rows, [name("territory.row.total", "Total"), ...totals], ...financialRows.map((row) => [row.label, ...row.values])];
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
    const columns = getDealerSummaryColumns(options.layout, options.comparison).map((column) => {
      if (options.comparison !== "planned") return column;
      if (column.key === "salesAchievement")
        return { ...column, labelKey: "territory.summary.plannedSalesAchv" as const, label: "Planned Products Sales Achv %" };
      if (column.key === "nbvAchievement")
        return { ...column, labelKey: "territory.summary.plannedNbvAchv" as const, label: "Planned Products NBV Achv %" };
      return column;
    });
    return writeWorkbook(columns,
      options.rows.map((row) => [row.name, ...columns.map((column) => column.available?.(row) === false ? row.nbvPending && ["actualNbv", "nbvAchievement"].includes(column.key) ? "Pending" : "—" : column.value(row))]),
      columns.map((column) => column.available?.(totals) === false ? totals.nbvPending && ["actualNbv", "nbvAchievement"].includes(column.key) ? "Pending" : "—" : column.value(totals)));
  }

  const columns = getProductPlanColumns(options.showAmounts);
  const numericTotals = productColumnTotals(options.rows, columns);
  // A grouped view (Category / Plan) also reviews its total against the units of all rows together.
  const reviewRows = options.rowLabel ? [...options.rows, combinedUnits(options.rows)] : options.rows;
  const totals = numericTotals.map((value, index) =>
    reviewRows.map(row => productColumnReview(row, columns[index].key)).find(Boolean) ?? value);
  const summary = options.creditSummary;
  const financialRows = summary ? [
    { id: "credits", label: name("territory.row.creditNotes", "Credit Notes"), sales: summary.applied ? summary.creditAmount : null, nbv: summary.applied ? summary.nbvAdjustment : null },
    { id: "net", label: name("territory.row.netSales", "Net Sales"), sales: summary.netSales, nbv: summary.netNbv },
  ].map((row) => ({ label: row.label, values: columns.map((column, index) => column.key === "actualAmount" ? row.sales ?? "—" : column.key === "actualNbv" ? row.nbv ?? (summary.nbvPending ? "Pending" : "—") : row.id === "net" ? totals[index] : "") })) : [];
  return writeWorkbook(columns,
    options.rows.flatMap((row) => [
      [row.productName, ...columns.map(column => planViewColumnReview(row, column.key) ?? column.value(row))],
      ...(row.children ?? []).map(child => [`  ${child.label}`, ...columns.map(column => planViewColumnReview(child, column.key) ?? column.value(child))]),
    ]),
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
