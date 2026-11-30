import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { DEFAULT_LABELS, labelCatalog, labelMeta, type LabelKey } from "@/features/labels/labels";
import { buildGroupPlanWorkbook, getDealerSummaryColumns, getProductPlanColumns } from "./group-plan-export";
import { durationColumns } from "./dealer-duration-values";
import { testLoader } from "../dealer-tags/test-loader";

const keys = (Object.keys(DEFAULT_LABELS) as LabelKey[]).filter((key) => key.startsWith("territory."));
assert.ok(keys.length > 140, "Territory Plan names are registered");

// Every Territory Plan name is listed under its own module in Labels, with a readable group.
assert.deepEqual(keys.filter((key) => labelMeta(key).module !== "Territory Plan"), []);
const catalog = labelCatalog({}).filter((entry) => entry.module === "Territory Plan");
assert.equal(catalog.length, keys.length);
assert.equal(labelMeta("territory.col.seasonQty").group, "Table Columns");
assert.equal(labelMeta("territory.tab.productPlan").group, "Navigation / Flip Buttons");
assert.equal(labelMeta("territory.drawer.salesOfficer").group, "Nested/Collapsible Table Columns");

// Every registered name is read by a Territory Plan screen (nothing editable that changes nothing).
const files: string[] = [];
(function walk(dir: string) {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) walk(path);
    else if (/\.(ts|tsx)$/.test(name) && !/\.(test|integration)\./.test(name) && !path.endsWith("labels/labels.ts")) files.push(path);
  }
})("src");
const source = files.map((file) => readFileSync(file, "utf8")).join("\n");
assert.deepEqual(keys.filter((key) => !source.includes(`"${key}"`)), [], "every Territory Plan label is used by a screen");

// Every table column definition carries a registered key whose default matches its wording.
for (const column of [...getProductPlanColumns(true), ...(["legacy", "season", "month", "range"] as const).flatMap((layout) => getDealerSummaryColumns(layout)), ...durationColumns])
  assert.equal(DEFAULT_LABELS[column.labelKey], column.label, `${column.labelKey} default`);
console.log("Territory Plan Labels: every name registered under Territory Plan, used by a screen, and matching column defaults: PASS");

// A renamed label changes the screen and the Excel export.
const renamed: Partial<Record<LabelKey, string>> = {
  "territory.summary.dealer": "Party", "territory.summary.monthlyPlan": "Target", "territory.row.total": "Grand Total",
  "territory.col.seasonQty": "Target Qty", "territory.col.product": "Item", "territory.export.season": "Crop Season",
};
const label = (key: LabelKey) => renamed[key] ?? DEFAULT_LABELS[key];
const { DealerFinancialSummaryTable } = testLoader({
  "@/features/labels/label-ui": { useLabelResolver: () => label },
  "@/features/dealers/dealer-name-ui": { DealerName: ({ name }: { name: string }) => name },
  "@/features/dealers/dealer-table-ui": { DealerTableBody: ({ children }: { children: React.ReactNode }) => <tbody>{children}</tbody> },
})<typeof import("./dealer-financial-summary-table")>("src/features/planning/dealer-financial-summary-table.tsx");
const markup = renderToStaticMarkup(<DealerFinancialSummaryTable rows={[{ dealerId: "d", name: "Dealer A", planAmount: 100, planNbv: 50, actualAmount: 80, actualNbv: 40 }]} />);
assert.ok(markup.includes(">Party<") && markup.includes(">Target<") && markup.includes(">Grand Total<"), "the table shows the renamed column and row names");
assert.ok(!markup.includes(">Monthly Plan<"));

const sheetOf = (workbook: XLSX.WorkBook) => XLSX.utils.sheet_to_json<(string | number)[]>(workbook.Sheets[workbook.SheetNames[0]], { header: 1 });
const product = {
  productName: "Neon", seasonQty: 10, seasonAmount: 1000, plannedAllMonths: 8, plannedAllMonthsAmount: 800, remaining: -2, remainingAmount: -200,
  seasonSales: 5, seasonSalesAmount: 500, pendingSales: -5, pendingAmount: -500, total: { qty: 4, amount: 400, nbv: 100 }, actual: { qty: 3, amount: 300, nbv: 75 },
};
const context = { group: "CG", season: "Kharif 2026", period: "Kharif 2026", officer: "All", plans: "Approved", category: "All Categories" };
const productSheet = sheetOf(buildGroupPlanWorkbook(XLSX, { ...context, label, view: "product", rows: [product], showAmounts: false, baseline: "Approved" }).workbook);
assert.ok(productSheet.some((row) => row[0] === "Crop Season"), "export header lines use Labels");
assert.ok(productSheet.some((row) => row[0] === "Item" && row[1] === "Target Qty"), "export column names use Labels");
assert.ok(productSheet.some((row) => row[0] === "Grand Total"));
const defaultSheet = sheetOf(buildGroupPlanWorkbook(XLSX, { ...context, view: "product", rows: [product], showAmounts: false, baseline: "Approved" }).workbook);
assert.ok(defaultSheet.some((row) => row[0] === "Product" && row[1] === "Season Qty"), "without overrides the export keeps the default names");
console.log("Territory Plan Labels: renamed names reach the table and the Excel export; defaults unchanged otherwise: PASS");
