import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { buildGroupPlanWorkbook, getProductPlanColumns, planViewColumnReview, productColumnReview, productColumnTotals } from "./group-plan-export";
import { categoryViewRows, computePlanSplits, dealerSalesIndex, groupedPlanViewRows, planViewRows, viewTotal, type ViewFigures } from "./product-plan-views";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
import type { GroupProductPlan } from "./group-plan.server";
import { decodeGroupReport, encodeGroupReport } from "./group-report-transport";
const plain = (value: unknown) => JSON.parse(JSON.stringify(value));

const categories = [
  { id: "ob", name: "O & B", nbvPercent: 0.35, notation: "O&B", color: null },
  { id: "pf", name: "Premium & Fertilizers", nbvPercent: 0.2, notation: "P&F", color: null },
];
const measure = (qty: number, amount: number, nbv: number) => ({ qty, amount, nbv });
function product(id: string, nbvPercent: number, f: { season: number; planned: number; sales: number; total: number; actual: number }, units?: string) {
  const seasonQty = f.season, plannedAllMonths = f.planned, seasonSales = f.sales;
  return {
    productId: id, productName: id.toUpperCase(), nbvPercent,
    seasonQty, seasonAmount: seasonQty * 100, plannedAllMonths, plannedAllMonthsAmount: plannedAllMonths * 100,
    seasonSales, seasonSalesAmount: seasonSales * 100,
    remaining: plannedAllMonths - seasonQty, remainingAmount: (plannedAllMonths - seasonQty) * 100,
    pendingSales: seasonSales - seasonQty, pendingAmount: (seasonSales - seasonQty) * 100,
    total: measure(f.total, f.total * 100, f.total * 100 * nbvPercent),
    actual: measure(f.actual, f.actual * 100, f.actual * 100 * nbvPercent),
    ...(units ? { periodSalesUnits: [{ unit: units, quantity: f.actual }], seasonSalesUnits: [{ unit: units, quantity: f.sales }] } : {}),
  };
}
const columns = getProductPlanColumns(true);
const products = [
  product("a", 0.35, { season: 10, planned: 8, sales: 6, total: 4, actual: 3 }, "kg"),
  product("b", 0.35, { season: 5, planned: 5, sales: 9, total: 2, actual: 7 }, "l"),
  product("c", 0.2, { season: 0, planned: 0, sales: 2, total: 0, actual: 2 }, "kg"),
  product("d", 0.99, { season: 1, planned: 1, sales: 1, total: 1, actual: 1 }, "kg"),
];
const sumColumns = (rows: readonly ViewFigures[]) => productColumnTotals(rows, columns);

// Category View: NBV categories in list order, then Uncategorized; sums equal the product totals.
const byCategory = categoryViewRows(products, categories);
assert.deepEqual(byCategory.map((row) => row.label), ["O & B", "Premium & Fertilizers", "Uncategorized"]);
assert.deepEqual(byCategory[0].products.map((row) => row.productId), ["b", "a"], "sidebar lists products by Act. Amt, highest first");
assert.equal(byCategory[0].seasonAmount, 1500); assert.equal(byCategory[0].actual.amount, 1000);
assert.equal(byCategory[0].pendingSales, 0); assert.equal(byCategory[0].remaining, -2);
assert.deepEqual(sumColumns(byCategory), sumColumns(products), "category rows add up to the Product View totals");
assert.equal(productColumnReview(byCategory[0], "periodSold"), "Mixed units", "kg and litres are never added as one quantity");
assert.equal(productColumnReview(byCategory[1], "periodSold"), undefined);
assert.equal(categoryViewRows([{ ...products[0], nbvPending: true }], categories)[0].label, "Uncategorized");
const singleUnitGroups = categoryViewRows([products[2], { ...products[1], nbvPercent: 0.99 }], categories);
assert.equal(productColumnReview(singleUnitGroups[0], "periodSold"), undefined); assert.equal(productColumnReview(singleUnitGroups[1], "periodSold"), undefined);
assert.equal(productColumnReview(viewTotal(singleUnitGroups), "periodSold"), "Mixed units", "the Total row never adds kg rows to litre rows");
const singleUnitBook = buildGroupPlanWorkbook(XLSX, { group: "CG", season: "S", period: "S", officer: "All", plans: "Approved", category: "All", view: "product", showAmounts: false, baseline: "Approved",
  rows: singleUnitGroups.map((row) => ({ ...row, productName: row.label })), rowLabel: "Category", viewLabel: "Category View" }).workbook;
const singleUnitSheet = XLSX.utils.sheet_to_json<(string | number)[]>(singleUnitBook.Sheets["Product Plan"], { header: 1 });
const totalRow = singleUnitSheet.find((row) => row[0] === "Total")!, headerRow = singleUnitSheet.find((row) => row[0] === "Category" && row[1] === "Season Qty")!;
assert.equal(totalRow[headerRow.indexOf("Period Sold")], "Mixed units"); assert.equal(totalRow[headerRow.indexOf("Act. Amt")], 900);
console.log("Category View: NBV category rows, list order, Uncategorized, sums, mixed units and sales-ordered products: PASS");

// Plan split: targeted dealer-products are Planned; Unplanned is the exact remainder of each product.
const splitProducts = [
  { ...product("a", 0.35, { season: 10, planned: 8, sales: 6, total: 4, actual: 3 }),
    contributions: [{ dealerId: "d1", ...measure(3, 300, 105) }, { dealerId: "d2", ...measure(1, 100, 35) }] },
  { ...product("c", 0.2, { season: 0, planned: 0, sales: 2, total: 0, actual: 2 }), contributions: [] },
];
const dealerRows = [
  { dealerId: "d1", productId: "a", seasonQty: 10, seasonAmount: 1000, plannedAllMonths: 6, plannedAllMonthsAmount: 600, seasonSales: 4, seasonSalesAmount: 400, actualQty: 2, actualAmount: 200, actualNbv: 70 },
  { dealerId: "d2", productId: "a", seasonQty: 0, seasonAmount: 0, plannedAllMonths: 2, plannedAllMonthsAmount: 200, seasonSales: 2, seasonSalesAmount: 200, actualQty: 1, actualAmount: 100, actualNbv: 35 },
  { dealerId: "d1", productId: "c", seasonQty: 0, seasonAmount: 0, seasonSales: 2, seasonSalesAmount: 200, actualQty: 2, actualAmount: 200, actualNbv: 40 },
];
const splits = computePlanSplits(splitProducts, dealerRows);
assert.deepEqual(splits.get("a")!.planned, { seasonQty: 10, seasonAmount: 1000, plannedAllMonths: 6, plannedAllMonthsAmount: 600, seasonSales: 4, seasonSalesAmount: 400, total: measure(3, 300, 105), actual: measure(2, 200, 70) });
assert.deepEqual(splits.get("a")!.unplanned, { seasonQty: 0, seasonAmount: 0, plannedAllMonths: 2, plannedAllMonthsAmount: 200, seasonSales: 2, seasonSalesAmount: 200, total: measure(1, 100, 35), actual: measure(1, 100, 35) });
assert.equal(splits.get("c")!.planned.actual.amount, 0); assert.equal(splits.get("c")!.unplanned.actual.amount, 200);

const withSplit = splitProducts.map((row) => ({ ...row, planSplit: splits.get(row.productId) }));
const plan = planViewRows(withSplit);
assert.deepEqual(plan.map((row) => row.label), ["Planned", "Unplanned"]);
assert.deepEqual(plan[0].products.map((row) => row.productId), ["a"], "a product with no target never appears under Planned");
assert.deepEqual(plan[1].products.map((row) => row.productId), ["c", "a"], "Unplanned products by Act. Amt, highest first");
assert.equal(plan[0].pendingSales, -6); assert.equal(plan[1].remaining, 2);
assert.deepEqual(sumColumns(plan), sumColumns(splitProducts), "Planned + Unplanned equals the Product View totals");
assert.deepEqual(planViewRows(splitProducts)[1].products.length, 2, "a response without a split keeps every product visible");
assert.deepEqual(splits.get("a")!.plannedDealerIds, ["d1"]);

// Sidebar drill-down: dealers who sold each product, their officer, split between Planned and Unplanned.
const sales = dealerSalesIndex(
  splitProducts.map((row) => ({ ...row, drawer: [{ dealerId: "d1", officerName: "Arjun" }, { dealerId: "d2", officerName: "Yash" }] })),
  [
    { dealerId: "d2", name: "Dealer Two", productId: "a", actualQty: 1, actualAmount: 100, actualNbv: 35, actualUnits: [{ unit: "kg", quantity: 1 }] },
    { dealerId: "d1", name: "Dealer One", productId: "a", actualQty: 0, actualAmount: 200, actualNbv: 70, actualUnits: [{ unit: "kg", quantity: 1.5 }, { unit: "l", quantity: 2 }] },
    { dealerId: "d1", name: "Dealer One", productId: "c", actualQty: 2, actualAmount: 200, actualNbv: 40 },
    { dealerId: "d3", name: "No Sale", productId: "a", actualQty: 0, actualAmount: 0, actualNbv: 0 },
  ]);
assert.deepEqual(sales.get("a")!.map((sale) => [sale.dealerName, sale.officerName, sale.amount]), [["Dealer One", "Arjun", 200], ["Dealer Two", "Yash", 100]], "highest amount first; dealers without sales are left out");
const drill = planViewRows(withSplit, sales);
assert.deepEqual(drill[0].products[0].dealers!.map((sale) => sale.dealerId), ["d1"], "Planned lists only dealers holding the seasonal target");
assert.deepEqual(drill[1].products.find((row) => row.productId === "a")!.dealers!.map((sale) => sale.dealerId), ["d2"]);
assert.deepEqual(drill[1].products.find((row) => row.productId === "c")!.dealers!.map((sale) => sale.dealerName), ["Dealer One"], "a dealer without a target for this product is Unplanned for it");
assert.equal(categoryViewRows(withSplit, categories, sales)[0].products.find((row) => row.productId === "a")!.dealers!.length, 2, "Category View lists every dealer");
console.log("Sidebar drill-down: dealers, officers, amounts, Planned/Unplanned dealer split: PASS");
console.log("Plan View: seasonal-target split, period plan from contributions, exact remainder and product totals: PASS");

// Sidebar and Excel follow the selected view.
const drawerModule = testLoader({ "@/features/dealers/dealer-name-ui": { DealerName: ({ name }: { name: string }) => name } })<typeof import("./product-group-drawer")>("src/features/planning/product-group-drawer.tsx");
const { ProductGroupDrawer, DealerSalesTable } = drawerModule;
const markup = renderToStaticMarkup(<ProductGroupDrawer group={byCategory[0]} columns={columns} rowHeading="Category View · Category" filterLabel="Kharif 2026" periodLabel="Kharif 2026 · Approved" onClose={() => {}} />);
assert.ok(markup.indexOf(">B<") < markup.indexOf(">A<"), "sidebar renders the highest-sales product first");
assert.ok(markup.includes("Mixed units") && markup.includes("O &amp; B") && markup.includes("2 products"));
assert.ok(markup.includes("Sold in more than one unit: 3 kg + 7 l"), "a Mixed units cell explains its units on hover");
const unplannedA = drill[1].products.find((row) => row.productId === "a")!;
const table = renderToStaticMarkup(<DealerSalesTable product={unplannedA} periodLabel="Kharif 2026 · Approved" />);
assert.ok(table.includes("Dealer Two") && table.includes("Yash") && table.includes("1 kg") && table.includes("Total · 1 dealer"));
assert.ok(!table.includes("Sales without dealer detail"), "dealer list reconciles to the product's Act. Amt");
const mixedDealer = renderToStaticMarkup(<DealerSalesTable product={drill[0].products[0]} periodLabel="Kharif 2026" />);
assert.ok(mixedDealer.includes("1.5 kg + 2 l"), "a dealer's quantity in two units is shown per unit");
const { workbook } = buildGroupPlanWorkbook(XLSX, { group: "CG", season: "Kharif 2026", period: "Kharif 2026", officer: "All", plans: "Approved", category: "All Categories",
  view: "product", showAmounts: true, baseline: "Approved", rows: byCategory.map((row) => ({ ...row, productName: row.label })), rowLabel: "Category", viewLabel: "Category View" });
const sheet = XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets["Product Plan"], { header: 1 });
assert.ok(sheet.some((row) => row[0] === "View" && row[1] === "Category View"));
const header = sheet.findIndex((row) => row[0] === "Category" && row[1] === "Season Qty");
assert.equal(sheet[header + 1][0], "O & B"); assert.equal(sheet[header + 3][0], "Uncategorized"); assert.equal(sheet[header + 4][0], "Total");
console.log("View Type sidebar and Excel: sales-ordered products, category heading, View line and totals: PASS");

const approvedGroupingRows: DealerProductFinancialRow[] = [
  { dealerId: "d1", name: "Dealer with approved plan", productId: "a", productName: "A", nbvPercent: 0.35,
    approvedSeasonProduct: true, seasonQty: 5, seasonAmount: 500, plannedAllMonths: 5, plannedAllMonthsAmount: 500,
    planAmount: 200, planNbv: 70, productPeriodPlan: measure(5, 500, 175),
    seasonSales: 4, seasonSalesAmount: 400, seasonUnits: [{ unit: "kg", quantity: 4 }],
    actualQty: 3, actualAmount: 300, actualNbv: 105, actualUnits: [{ unit: "kg", quantity: 3 }] },
  { dealerId: "d1", name: "Dealer with approved plan", productId: "b", productName: "B", nbvPercent: 0.35,
    planAmount: 0, planNbv: 0, actualQty: 1, actualAmount: 100, actualNbv: 35, actualUnits: [{ unit: "l", quantity: 1 }] },
  { dealerId: "d2", name: "Draft-only dealer", productId: "b", productName: "B", nbvPercent: 0.35,
    seasonQty: 8, seasonAmount: 800, productPeriodPlan: measure(2, 200, 70), planAmount: 200, planNbv: 70,
    actualQty: 2, actualAmount: 200, actualNbv: 70 },
];
const both = groupedPlanViewRows(products, approvedGroupingRows, "both");
assert.deepEqual(both.map(row => [row.label, row.dealerCount, row.children?.map(child => child.label)]), [
  ["Planned", 1, ["Planned Products", "Unplanned Products"]], ["Unplanned", 1, ["Unplanned Products"]],
]);
assert.deepEqual(both.map(row => row.actual.amount), [400, 200]);
assert.deepEqual(both[0].children?.map(row => [row.actual.amount, row.total.amount]), [[300, 500], [100, 0]]);
assert.deepEqual(both[0].children?.[1].products[0].dealers?.map(row => row.dealerId), ["d1"]);
assert.equal(planViewColumnReview(both[0].children![1], "planAmount"), "—");
assert.equal(planViewColumnReview(both[0].children![0], "remaining"), undefined, "a fully allocated plan has a real zero");
assert.equal(both[0].children![0].remaining, 0);
assert.equal(planViewColumnReview(both[0], "periodSold"), "Mixed units");
assert.equal(groupedPlanViewRows([products[1]], approvedGroupingRows, "both")[0].actual.amount, 100,
  "Category hides a product's figures without changing its dealer's approved classification");
const dealerOnly = groupedPlanViewRows(products, approvedGroupingRows, "dealers");
assert.deepEqual(dealerOnly.map(row => row.dealers?.map(dealer => [dealer.name, dealer.actual.amount])), [
  [["Dealer with approved plan", 400]], [["Draft-only dealer", 200]],
]);
assert.deepEqual(groupedPlanViewRows(products, approvedGroupingRows, "products").map(row => row.actual.amount), [300, 300]);
const groupingExport = buildGroupPlanWorkbook(XLSX, { group: "CG", season: "S", period: "S", officer: "All", plans: "Approved", category: "All",
  view: "product", showAmounts: false, baseline: "Approved", rowLabel: "Plan",
  rows: both.map(row => ({ ...row, productName: row.label })),
}).workbook;
const groupSheet = XLSX.utils.sheet_to_json<(string | number)[]>(groupingExport.Sheets["Product Plan"], { header: 1 });
const groupHeader = groupSheet.find(row => row[0] === "Plan")!;
assert.deepEqual(groupSheet.slice(-6).map(row => row[0]), ["Planned", "  Planned Products", "  Unplanned Products", "Unplanned", "  Unplanned Products", "Total"]);
assert.equal(groupSheet.at(-1)![groupHeader.indexOf("Act. Amt")], 600, "Excel counts the parents once");
assert.equal(groupSheet.find(row => row[0] === "  Unplanned Products")![groupHeader.indexOf("Plan Amt")], "—");
console.log("Plan View grouping: approved dealer membership, product subrows, dealer drill-downs, filtered categories, missing values and unduplicated Excel totals: PASS");

// The report service attaches the split only for Plan View, before dealer rows lose their season fields.
async function serviceChecks() {
  const season = { id: "kharif", name: "Kharif", year: 2026, status: "OPEN", startMonth: null, startYear: null, endMonth: null, endYear: null,
    months: [{ id: "k-11", name: "Nov", order: 1, calendarYear: 2026, calendarMonth: 11 }] };
  const report = (): GroupProductPlan => ({
    groupName: "CG", seasonName: "Kharif", monthlyMode: "PACK_SIZE", seasonalMode: "PACK_SIZE", months: [], packSizes: [],
    filter: { buckets: ["approved"], view: "total", monthIds: [] },
    officers: { total: 1, includedCount: 1, byBucket: { approved: [], submitted: [], draft: [] }, excluded: [] },
    products: [{ ...splitProducts[0], technicalName: null, rate: 100, isClearance: false, clearanceQty: null,
      byBucket: { approved: { qty: 4, amount: 400, nbv: 140, officerCount: 1 }, submitted: { qty: 0, amount: 0, nbv: 0, officerCount: 0 }, draft: { qty: 0, amount: 0, nbv: 0, officerCount: 0 } },
      contributions: splitProducts[0].contributions.map((c) => ({ ...c, bucket: "approved" as const, officerId: "o", officerName: "O", dealerName: c.dealerId, planId: "p", planType: "SEASONAL" as const, version: 1, status: "APPROVED", monthId: null, monthName: null })),
      drawer: [] }],
    dealerProducts: dealerRows.filter((row) => row.productId === "a").map((row) => ({ ...row, name: row.dealerId, productName: "A", nbvPercent: 0.35, planAmount: 0, planNbv: 0, approvedSeasonProduct: row.dealerId === "d1" })),
    calendarActuals: [{ monthKey: "2026-11", dealerId: "d1", productId: "a", qty: 2, amount: 200, nbv: 70, season: false, period: true, units: [] },
      { monthKey: "2026-11", dealerId: "d2", productId: "a", qty: 1, amount: 100, nbv: 35, season: false, period: true, units: [] }],
  });
  const load = testLoader({
    "@/lib/http": { ApiError: TestApiError },
    "@prisma/client": { Role: { REGIONAL_MANAGER: "REGIONAL_MANAGER" } },
    "@/features/accounts/permissions": { isAdministrativeRole: () => true },
    "@/lib/prisma": { prisma: { userGroup: { findMany: async () => [{ id: "cg", name: "CG" }] }, season: { findMany: async () => [season] }, seasonPlan: { findMany: async () => [] } } },
    "./group-plan.server": { getGroupProductPlan: async () => report() },
  });
  const { getGroupReport } = load<typeof import("./group-report.server")>("src/features/planning/group-report.server.ts");
  const actor = { userId: "admin", username: "admin", role: "SUPER_ADMIN" as const, groupId: null };
  const base = { buckets: ["approved"] as "approved"[], view: "total" as const, monthIds: [] };
  const planned = await getGroupReport(actor, "cg", "kharif", { ...base, productView: "plan" });
  const split = planned.products[0].planSplit!;
  assert.equal(split.planned.seasonQty, 10); assert.equal(split.planned.total.amount, 300); assert.equal(split.planned.actual.amount, 200);
  assert.equal(split.unplanned.actual.amount, 100); assert.equal(split.unplanned.plannedAllMonths, 2);
  const groupedWire = decodeGroupReport(JSON.parse(JSON.stringify(encodeGroupReport(planned))));
  const plannedPart = groupedPlanViewRows(groupedWire.products, groupedWire.creditDealerProducts ?? [], "both")[0];
  assert.deepEqual(plain([plannedPart.seasonQty, plannedPart.total.amount, plannedPart.actual.amount]), [10, 300, 200]);
  const productReport = await getGroupReport(actor, "cg", "kharif", base);
  assert.equal(productReport.products[0].planSplit, undefined);
  const decoded = decodeGroupReport(JSON.parse(JSON.stringify(encodeGroupReport(productReport))));
  const dealerFigures = decoded.creditDealerProducts!;
  assert.deepEqual(
    dealerFigures.map(row => [row.dealerId, row.seasonQty, row.seasonAmount, row.plannedAllMonths, row.plannedAllMonthsAmount, row.actualQty, row.actualAmount, row.actualNbv]),
    [["d1", 10, 1000, 6, 600, 2, 200, 70], ["d2", 0, 0, 2, 200, 1, 100, 35]],
    "each dealer keeps their season baseline and the requested period's actuals through the API transport",
  );

  const { ProductDealerTable } = testLoader({
    "@/features/dealers/dealer-name-ui": { DealerName: ({ name }: { name: string }) => name },
  })<typeof import("./product-dealer-drawer")>("src/features/planning/product-dealer-drawer.tsx");
  const [first, second] = dealerFigures;
  const dealerTable = renderToStaticMarkup(<ProductDealerTable product={{ ...decoded.products[0], nbvPending: true }} rows={[
    { ...second, name: "Plan Only", actualQty: 0, actualAmount: 0, actualNbv: 0 },
    { ...first, name: "Dealer With Sales", actualUnits: [{ unit: "kg", quantity: 1.5 }, { unit: "l", quantity: 2 }], nbvPending: true },
    { ...second, dealerId: "other", productId: "elsewhere", name: "Other Product" },
  ]} />);
  for (const heading of ["Season Plan Qty", "Season Plan ₹", "Plan (All Months) Qty", "Plan (All Months) ₹", "Actual Sales Qty", "Actual Sales ₹", "Actual NBV ₹"]) {
    assert.ok(dealerTable.includes(heading), heading);
  }
  assert.ok(dealerTable.includes("Dealer With Sales") && dealerTable.includes("Plan Only"));
  assert.ok(dealerTable.indexOf("Dealer With Sales") < dealerTable.indexOf("Plan Only"));
  assert.ok(dealerTable.includes("1.5 kg + 2 l") && dealerTable.includes("Pending") && dealerTable.includes(">Total<"));
  assert.ok(!dealerTable.includes("Other Product") && !dealerTable.includes("Sales Officer"));
  console.log("Product dealer table: filtered plans and period actuals travel through the report and render together: PASS");
  console.log("Plan View service: split attached for Plan View only, from the merged dealer rows and contributions: PASS");
}
void serviceChecks().catch((error) => { console.error(error); process.exitCode = 1; });
