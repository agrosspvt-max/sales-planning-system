import { categoryForNbv, type Category } from "@/lib/product-category";
import type { LabelKey } from "@/features/labels/labels";
import type { DealerProductFinancialRow } from "./group-dealer-summary";

/** Product Plan "View Type": the original product rows, NBV categories, or seasonal-target split. */
export type ProductPlanView = "product" | "category" | "plan";
export const PRODUCT_PLAN_VIEWS: { value: ProductPlanView; label: string; labelKey: LabelKey }[] = [
  { value: "product", label: "Product View", labelKey: "territory.view.product" },
  { value: "category", label: "Category View", labelKey: "territory.view.category" },
  { value: "plan", label: "Plan View", labelKey: "territory.view.plan" },
];

export const PLAN_VIEW_SCOPES = [
  { value: "products", labelKey: "territory.view.unplannedProducts" },
  { value: "dealers", labelKey: "territory.view.unplannedDealers" },
  { value: "both", labelKey: "territory.view.both" },
] as const;
export type PlanViewScope = (typeof PLAN_VIEW_SCOPES)[number]["value"];

type PlanField = "season" | "allMonths" | "seasonSales" | "periodPlan" | "actual";
const planColumnFields: Record<string, PlanField[]> = {
  seasonQty: ["season"], seasonAmount: ["season"],
  plannedAllMonths: ["allMonths"], plannedAllMonthsAmount: ["allMonths"],
  remaining: ["season", "allMonths"], remainingAmount: ["season", "allMonths"],
  seasonSales: ["seasonSales"], seasonSalesAmount: ["seasonSales"],
  pendingSales: ["season", "seasonSales"], pendingAmount: ["season", "seasonSales"],
  periodPlan: ["periodPlan"], planAmount: ["periodPlan"], planNbv: ["periodPlan"],
  periodSold: ["actual"], actualAmount: ["actual"], actualNbv: ["actual"],
};

type Units = { unit: string; quantity: number }[];
type Measure = { qty: number; amount: number; nbv: number };

/** Additive Product Plan figures. Remaining and Pending are derived, exactly as for a product row. */
export interface PlanFigures {
  seasonQty: number;
  seasonAmount: number;
  plannedAllMonths: number;
  plannedAllMonthsAmount: number;
  seasonSales: number;
  seasonSalesAmount: number;
  total: Measure;
  actual: Measure;
}
export interface PlanSplit {
  planned: PlanFigures;
  unplanned: PlanFigures;
  /** Dealers holding a seasonal target for this product (their sales are Planned). */
  plannedDealerIds?: string[];
}

/** One dealer's sales of a product in the selected period, with the officer who owns the dealer. */
export interface DealerSale {
  dealerId: string;
  dealerName: string;
  officerName: string;
  qty: number;
  amount: number;
  nbv: number;
  units?: Units;
  nbvPending?: boolean;
}

/** The figures a Product Plan table row renders. */
export interface ViewFigures extends PlanFigures {
  planFields?: PlanField[];
  remaining: number;
  remainingAmount: number;
  pendingSales: number;
  pendingAmount: number;
  nbvPending?: boolean;
  seasonSalesUnits?: Units;
  periodSalesUnits?: Units;
}
export interface ViewProduct extends ViewFigures {
  productId: string;
  productName: string;
  nbvPercent: number;
  isClearance?: boolean;
  clearanceQty?: number | null;
  /** Dealers who sold this product in the selected period, highest amount first. */
  dealers?: DealerSale[];
}
export interface ViewDealer extends ViewFigures {
  dealerId: string;
  name: string;
}
export interface ViewGroup extends ViewFigures {
  key: string;
  label: string;
  category?: Category | null;
  dealerCount?: number;
  dealers?: ViewDealer[];
  children?: ViewGroup[];
  /** Products behind this row, highest Act. Amt (selected period) first. */
  products: ViewProduct[];
}

interface SourceProduct extends ViewFigures {
  productId: string;
  productName: string;
  nbvPercent: number;
  isClearance?: boolean;
  clearanceQty?: number | null;
  planSplit?: PlanSplit;
  drawer?: { dealerId: string; officerName: string }[];
}
interface SourceDealerSale {
  dealerId: string;
  name: string;
  productId: string;
  actualQty: number;
  actualAmount: number;
  actualNbv: number;
  actualUnits?: Units;
  nbvPending?: boolean;
}
type DealerIndex = Map<string, DealerSale[]>;

/**
 * Per product, the dealers with sales in the selected period (from the report's dealer-product rows, the same
 * evidence as Act. Amt) and their officer from the product's drawer contributions.
 */
export function dealerSalesIndex(products: readonly SourceProduct[], rows: readonly SourceDealerSale[]): DealerIndex {
  const officers = new Map<string, Set<string>>();
  for (const product of products)
    for (const entry of product.drawer ?? []) {
      const key = `${product.productId}:${entry.dealerId}`;
      officers.set(key, (officers.get(key) ?? new Set<string>()).add(entry.officerName));
    }
  const index: DealerIndex = new Map();
  for (const row of rows) {
    if (!row.actualQty && !row.actualAmount && !row.actualNbv && !row.actualUnits?.length) continue;
    const list = index.get(row.productId) ?? [];
    list.push({
      dealerId: row.dealerId, dealerName: row.name,
      officerName: [...(officers.get(`${row.productId}:${row.dealerId}`) ?? [])].sort().join(", ") || "—",
      qty: row.actualQty, amount: row.actualAmount, nbv: row.actualNbv,
      ...(row.actualUnits?.length ? { units: row.actualUnits } : {}),
      ...(row.nbvPending ? { nbvPending: true } : {}),
    });
    index.set(row.productId, list);
  }
  for (const list of index.values()) list.sort((a, b) => b.amount - a.amount || a.dealerName.localeCompare(b.dealerName));
  return index;
}

/** "120 kg + 5 L" for a quantity that spans more than one unit. */
export function unitBreakdown(units?: Units) {
  const fmt = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 6 });
  return (units ?? []).filter((unit) => unit.quantity).map((unit) => `${fmt.format(unit.quantity)} ${unit.unit}`).join(" + ");
}

// Subtraction of sums can leave float dust (1e-12); keep quantities at 6 and money at 4 decimals.
const roundQty = (value: number) => Math.round(value * 1e6) / 1e6 || 0;
const roundMoney = (value: number) => Math.round(value * 1e4) / 1e4 || 0;
const emptyMeasure = (): Measure => ({ qty: 0, amount: 0, nbv: 0 });
export const emptyPlanFigures = (): PlanFigures => ({
  seasonQty: 0, seasonAmount: 0, plannedAllMonths: 0, plannedAllMonthsAmount: 0,
  seasonSales: 0, seasonSalesAmount: 0, total: emptyMeasure(), actual: emptyMeasure(),
});

function addFigures(target: PlanFigures, source: PlanFigures, sign = 1) {
  target.seasonQty += sign * source.seasonQty;
  target.seasonAmount += sign * source.seasonAmount;
  target.plannedAllMonths += sign * source.plannedAllMonths;
  target.plannedAllMonthsAmount += sign * source.plannedAllMonthsAmount;
  target.seasonSales += sign * source.seasonSales;
  target.seasonSalesAmount += sign * source.seasonSalesAmount;
  for (const key of ["total", "actual"] as const) {
    target[key].qty += sign * source[key].qty;
    target[key].amount += sign * source[key].amount;
    target[key].nbv += sign * source[key].nbv;
  }
}
function rounded(figures: PlanFigures): PlanFigures {
  const measure = (m: Measure) => ({ qty: roundQty(m.qty), amount: roundMoney(m.amount), nbv: roundMoney(m.nbv) });
  return {
    seasonQty: roundQty(figures.seasonQty), seasonAmount: roundMoney(figures.seasonAmount),
    plannedAllMonths: roundQty(figures.plannedAllMonths), plannedAllMonthsAmount: roundMoney(figures.plannedAllMonthsAmount),
    seasonSales: roundQty(figures.seasonSales), seasonSalesAmount: roundMoney(figures.seasonSalesAmount),
    total: measure(figures.total), actual: measure(figures.actual),
  };
}
function baseFigures(row: PlanFigures): PlanFigures {
  return {
    seasonQty: row.seasonQty, seasonAmount: row.seasonAmount,
    plannedAllMonths: row.plannedAllMonths, plannedAllMonthsAmount: row.plannedAllMonthsAmount,
    seasonSales: row.seasonSales, seasonSalesAmount: row.seasonSalesAmount,
    total: { ...row.total }, actual: { ...row.actual },
  };
}
/** Same Territory Plan rules as a product row: Remaining = Planned (All Months) − Season; Pending = Sales − Season. */
function derive(figures: PlanFigures, extra: Pick<ViewFigures, "nbvPending" | "seasonSalesUnits" | "periodSalesUnits" | "planFields">): ViewFigures {
  return {
    ...figures,
    remaining: roundQty(figures.plannedAllMonths - figures.seasonQty),
    remainingAmount: roundMoney(figures.plannedAllMonthsAmount - figures.seasonAmount),
    pendingSales: roundQty(figures.seasonSales - figures.seasonQty),
    pendingAmount: roundMoney(figures.seasonSalesAmount - figures.seasonAmount),
    ...(extra.planFields ? { planFields: extra.planFields } : {}),
    ...(extra.nbvPending ? { nbvPending: true } : {}),
    ...(extra.seasonSalesUnits?.length ? { seasonSalesUnits: extra.seasonSalesUnits } : {}),
    ...(extra.periodSalesUnits?.length ? { periodSalesUnits: extra.periodSalesUnits } : {}),
  };
}
function unitUnion(rows: (Units | undefined)[]): Units | undefined {
  const map = new Map<string, number>();
  for (const units of rows) for (const unit of units ?? []) map.set(unit.unit, (map.get(unit.unit) ?? 0) + unit.quantity);
  return map.size ? [...map].map(([unit, quantity]) => ({ unit, quantity })) : undefined;
}
const hasFigures = (row: ViewFigures) =>
  [row.seasonQty, row.seasonAmount, row.plannedAllMonths, row.plannedAllMonthsAmount, row.seasonSales, row.seasonSalesAmount,
    row.total.qty, row.total.amount, row.total.nbv, row.actual.qty, row.actual.amount, row.actual.nbv].some(Boolean);
const bySales = (a: ViewProduct, b: ViewProduct) =>
  b.actual.amount - a.actual.amount || b.seasonSalesAmount - a.seasonSalesAmount || a.productName.localeCompare(b.productName);

function viewProduct(row: SourceProduct, figures: PlanFigures, dealers?: DealerSale[]): ViewProduct {
  return {
    productId: row.productId, productName: row.productName, nbvPercent: row.nbvPercent,
    ...(row.isClearance ? { isClearance: true, clearanceQty: row.clearanceQty ?? null } : {}),
    ...derive(figures, row),
    ...(dealers ? { dealers } : {}),
  };
}
function group(key: string, label: string, products: ViewProduct[], category?: Category | null): ViewGroup {
  const sum = emptyPlanFigures();
  for (const product of products) addFigures(sum, product);
  return {
    key, label, ...(category !== undefined ? { category } : {}),
    ...derive(rounded(sum), {
      nbvPending: products.some((product) => product.nbvPending),
      seasonSalesUnits: unitUnion(products.map((product) => product.seasonSalesUnits)),
      periodSalesUnits: unitUnion(products.map((product) => product.periodSalesUnits)),
      ...(products.some(product => product.planFields) ? { planFields: [...new Set(products.flatMap(product => product.planFields ?? []))] } : {}),
    }),
    products: [...products].sort(bySales),
  };
}

/** The Total row of a grouped view; its units span every visible row, so kg and litres are never summed. */
export function viewTotal(rows: readonly ViewGroup[]): ViewGroup {
  return group("total", "Total", rows.flatMap((row) => row.products));
}

/** One row per NBV category (category list order), then Uncategorized; a row's figures are the sum of its products. */
export function categoryViewRows(products: readonly SourceProduct[], categories: readonly Category[], dealers?: DealerIndex): ViewGroup[] {
  const buckets = new Map<string, { category: Category | null; products: ViewProduct[] }>();
  for (const row of products) {
    const category = row.nbvPending ? null : categoryForNbv(row.nbvPercent, [...categories]);
    const key = category?.id ?? "uncategorized";
    const bucket = buckets.get(key) ?? { category, products: [] };
    bucket.products.push(viewProduct(row, baseFigures(row), dealers ? dealers.get(row.productId) ?? [] : undefined));
    buckets.set(key, bucket);
  }
  const order = new Map(categories.map((category, index) => [category.id, index]));
  return [...buckets.entries()]
    .sort(([a], [b]) => (order.get(a) ?? Number.MAX_SAFE_INTEGER) - (order.get(b) ?? Number.MAX_SAFE_INTEGER))
    .map(([key, bucket]) => group(key, bucket.category?.name ?? "Uncategorized", bucket.products, bucket.category));
}

/** Planned (dealer has a seasonal target for the product) and Unplanned rows; together they equal the product totals. */
export function planViewRows(products: readonly SourceProduct[], dealers?: DealerIndex): ViewGroup[] {
  const planned: ViewProduct[] = [], unplanned: ViewProduct[] = [];
  for (const row of products) {
    const sales = dealers ? dealers.get(row.productId) ?? [] : undefined;
    if (!row.planSplit) {
      // Without a split (e.g. a cached response), everything stays visible and unclassified as Unplanned.
      unplanned.push(viewProduct(row, baseFigures(row), sales));
      continue;
    }
    const targeted = new Set(row.planSplit.plannedDealerIds ?? []);
    const plannedPart = viewProduct(row, row.planSplit.planned, sales?.filter((sale) => targeted.has(sale.dealerId)));
    const unplannedPart = viewProduct(row, row.planSplit.unplanned, sales?.filter((sale) => !targeted.has(sale.dealerId)));
    if (hasFigures(plannedPart)) planned.push(plannedPart);
    if (hasFigures(unplannedPart)) unplanned.push(unplannedPart);
  }
  return [group("planned", "Planned", planned), group("unplanned", "Unplanned", unplanned)];
}

interface SplitDealerRow {
  dealerId: string;
  productId: string;
  seasonQty?: number;
  seasonAmount?: number;
  plannedAllMonths?: number;
  plannedAllMonthsAmount?: number;
  seasonSales?: number;
  seasonSalesAmount?: number;
  actualQty: number;
  actualAmount: number;
  actualNbv: number;
}
interface SplitProductRow extends PlanFigures {
  productId: string;
  contributions: { dealerId: string; qty: number; amount: number; nbv: number }[];
}

/**
 * Split each product by whether the dealer holds a seasonal target (Season Baseline) for it.
 * Planned takes the targeted dealers' season, all-month, sales and period-plan figures; Unplanned is the
 * remainder of the product row, so Planned + Unplanned always equals the Product View figures.
 */
export function computePlanSplits(products: readonly SplitProductRow[], dealerRows: readonly SplitDealerRow[]) {
  const targeted = new Set<string>();
  const targetedDealers = new Map<string, Set<string>>();
  const plannedByProduct = new Map<string, PlanFigures>();
  for (const row of dealerRows) {
    if (!((row.seasonQty ?? 0) > 0 || (row.seasonAmount ?? 0) > 0)) continue;
    targeted.add(`${row.dealerId}:${row.productId}`);
    targetedDealers.set(row.productId, (targetedDealers.get(row.productId) ?? new Set<string>()).add(row.dealerId));
    const planned = plannedByProduct.get(row.productId) ?? emptyPlanFigures();
    planned.seasonQty += row.seasonQty ?? 0;
    planned.seasonAmount += row.seasonAmount ?? 0;
    planned.plannedAllMonths += row.plannedAllMonths ?? 0;
    planned.plannedAllMonthsAmount += row.plannedAllMonthsAmount ?? 0;
    planned.seasonSales += row.seasonSales ?? 0;
    planned.seasonSalesAmount += row.seasonSalesAmount ?? 0;
    planned.actual.qty += row.actualQty;
    planned.actual.amount += row.actualAmount;
    planned.actual.nbv += row.actualNbv;
    plannedByProduct.set(row.productId, planned);
  }
  const splits = new Map<string, PlanSplit>();
  for (const product of products) {
    const planned = plannedByProduct.get(product.productId) ?? emptyPlanFigures();
    // Period Plan follows the same contributions the product total is built from (seasonal targets in
    // Seasonal Total, monthly plans for a month or range), counted Planned for targeted dealers only.
    for (const contribution of product.contributions)
      if (targeted.has(`${contribution.dealerId}:${product.productId}`)) {
        planned.total.qty += contribution.qty;
        planned.total.amount += contribution.amount;
        planned.total.nbv += contribution.nbv;
      }
    const unplanned = baseFigures(product);
    addFigures(unplanned, planned, -1);
    const plannedDealerIds = [...(targetedDealers.get(product.productId) ?? [])].sort();
    splits.set(product.productId, { planned: rounded(planned), unplanned: rounded(unplanned), plannedDealerIds });
  }
  return splits;
}


export function missingPlanViewValue(row: ViewFigures, columnKey: string): boolean {
  const fields = row.planFields;
  return !!fields && (planColumnFields[columnKey]?.every(field => !fields.includes(field)) ?? false);
}

function dealerProductFigures(row: DealerProductFinancialRow): ViewFigures {
  const figures: PlanFigures = {
    seasonQty: row.seasonQty ?? 0, seasonAmount: row.seasonAmount ?? 0,
    plannedAllMonths: row.plannedAllMonths ?? 0, plannedAllMonthsAmount: row.plannedAllMonthsAmount ?? 0,
    seasonSales: row.seasonSales ?? 0, seasonSalesAmount: row.seasonSalesAmount ?? 0,
    total: row.productPeriodPlan ?? emptyMeasure(),
    actual: { qty: row.actualQty, amount: row.actualAmount, nbv: row.actualNbv },
  };
  const planFields: PlanField[] = [];
  if (figures.seasonQty || figures.seasonAmount) planFields.push("season");
  if (figures.plannedAllMonths || figures.plannedAllMonthsAmount) planFields.push("allMonths");
  if (figures.seasonSales || figures.seasonSalesAmount || row.seasonUnits?.length) planFields.push("seasonSales");
  if (row.productPeriodPlan) planFields.push("periodPlan");
  if (row.actualQty || row.actualAmount || row.actualNbv || row.actualUnits?.length || row.nbvPending) planFields.push("actual");
  return derive(figures, { planFields, nbvPending: row.nbvPending, seasonSalesUnits: row.seasonUnits, periodSalesUnits: row.actualUnits });
}

function bucketRows<T>(rows: readonly T[], key: (row: T) => string): Map<string, T[]> {
  const buckets = new Map<string, T[]>();
  for (const row of rows) {
    const id = key(row);
    const bucket = buckets.get(id);
    if (bucket) bucket.push(row);
    else buckets.set(id, [row]);
  }
  return buckets;
}

function sumPlanRows(rows: readonly ViewFigures[]) {
  const sum = emptyPlanFigures();
  for (const row of rows) addFigures(sum, row);
  return derive(rounded(sum), {
    planFields: [...new Set(rows.flatMap(row => row.planFields ?? []))],
    nbvPending: rows.some(row => row.nbvPending),
    seasonSalesUnits: unitUnion(rows.map(row => row.seasonSalesUnits)),
    periodSalesUnits: unitUnion(rows.map(row => row.periodSalesUnits)),
  });
}

/** Plan membership is read from the approved seasonal plan before the Category filter is applied. */
export function groupedPlanViewRows(
  products: readonly SourceProduct[],
  dealerRows: readonly DealerProductFinancialRow[],
  scope: PlanViewScope,
): ViewGroup[] {
  const plannedDealers = new Set(dealerRows.filter(row => row.approvedSeasonProduct).map(row => row.dealerId));
  const productById = new Map(products.map(product => [product.productId, product]));
  const allSales = dealerSalesIndex(products, dealerRows.filter(row => productById.has(row.productId)));
  const rows = dealerRows.flatMap(row => {
    if (!productById.has(row.productId)) return [];
    const figures = dealerProductFigures(row);
    return row.approvedSeasonProduct || figures.planFields?.length ? [{ ...row, figures }] : [];
  });
  type Detail = (typeof rows)[number];
  const buildGroup = (key: string, label: string, items: readonly Detail[]): ViewGroup => {
    const productRows = [...bucketRows(items, row => row.productId)].map(([id, entries]) => {
      const itemDealers = new Set(entries.map(row => row.dealerId));
      const sum = sumPlanRows(entries.map(row => row.figures));
      return viewProduct({ ...productById.get(id)!, ...sum }, sum, allSales.get(id)?.filter(sale => itemDealers.has(sale.dealerId)));
    });
    return { planFields: [], ...group(key, label, productRows) };
  };
  if (scope === "products") {
    return [
      buildGroup("planned", "Planned", rows.filter(row => row.approvedSeasonProduct)),
      buildGroup("unplanned", "Unplanned", rows.filter(row => !row.approvedSeasonProduct)),
    ];
  }

  return [true, false].map(planned => {
    const key = planned ? "planned" : "unplanned";
    const label = planned ? "Planned" : "Unplanned";
    const items = rows.filter(row => plannedDealers.has(row.dealerId) === planned);
    const group = buildGroup(key, label, items);
    const byDealer = bucketRows(items, row => row.dealerId);
    group.dealerCount = byDealer.size;
    if (scope === "dealers") {
      group.dealers = [...byDealer].map(([dealerId, entries]) => ({
        dealerId, name: entries[0].name, ...sumPlanRows(entries.map(row => row.figures)),
      })).sort((a, b) => b.actual.amount - a.actual.amount || a.name.localeCompare(b.name));
    } else {
      group.children = [
        ...(planned ? [buildGroup(`${key}-planned-products`, "Planned Products", items.filter(row => row.approvedSeasonProduct))] : []),
        buildGroup(`${key}-unplanned-products`, "Unplanned Products", items.filter(row => !row.approvedSeasonProduct)),
      ];
    }
    return group;
  });
}
