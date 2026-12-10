import assert from "node:assert/strict";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as XLSX from "xlsx";
import { dealerSummaryRows } from "./dealer-summary-values";
import { monthlyDealerSummaryRows } from "./monthly-dealer-summary-values";
import {
  dealerFinancialTotals,
  getDealerSummaryColumns,
  buildGroupPlanWorkbook,
} from "./group-plan-export";
import { encodeGroupReport, decodeGroupReport } from "./group-report-transport";
import type { GroupProductPlan } from "./group-plan.server";
import type { MonthlyData } from "./types";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
import { testLoader, TestApiError } from "../dealer-tags/test-loader";

const months = ["April", "May", "June", "July"].map((name, index) => ({
  id: name.toLowerCase(),
  name,
  calendarMonth: index + 4,
  calendarYear: 2026,
  order: index + 1,
  status: "OPEN" as const,
  editable: false,
}));
const product = {
  planLineId: "line",
  productId: "p",
  productName: "Product",
  rate: 1,
  nbvPercent: 0.5,
  target: 100,
  seasonPlanAmount: 100,
  seasonPlanNbv: 50,
  monthly: {
    april: { plan: 0, sale: 0, saleAmount: 0 },
    may: { plan: 15, sale: 999, saleAmount: 10 },
    june: { plan: 30, sale: 888, saleAmount: 20 },
    july: { plan: 35, sale: 777, saleAmount: 0 },
  },
};
const data: MonthlyData = {
  planId: "plan",
  seasonName: "Kharif 2026",
  monthlyMode: "AMOUNT",
  canEdit: false,
  months: [months[1]],
  summaryMonths: months,
  dealers: [
    {
      dealerId: "d",
      dealerName: "Dealer",
      products: [{ ...product, monthly: { may: product.monthly.may } }],
    },
  ],
  summaryDealers: [
    {
      dealerId: "d",
      dealerName: "Dealer",
      products: [
        product,
        {
          ...product,
          planLineId: "bag",
          productName: "BAG",
          seasonPlanAmount: 999,
          seasonPlanNbv: 999,
        },
      ],
    },
  ],
};
const stored = JSON.stringify(data);
const cell = (line: string, month: string) => ({
  plan: line === "line" && month === "may" ? 15 : 0,
});
const col = (layout: "month" | "season" | "range", key: string) =>
  getDealerSummaryColumns(layout).find((column) => column.key === key)!;
for (const [month, pending] of [
  ["may", 100],
  ["june", 90],
  ["july", 70],
] as const) {
  const row = monthlyDealerSummaryRows(data, [month], cell)[0];
  assert.equal(col("month", "seasonSalesPending").value(row), pending);
  assert.equal(col("month", "seasonNbvPending").value(row), pending * 0.5);
}
const may = monthlyDealerSummaryRows(data, ["may"], cell)[0];
assert.equal(may.actualAmount, 10, "use recorded sale value, never the unrelated quantity");
assert.equal(may.planAmount, 15);
assert.equal(may.planNbv, 7.5);
assert.equal(col("month", "salesAchievement").value(may), 10 / 15);
assert.equal(
  col("season", "salesAchievement").value(may),
  0.1,
  "season achievement uses original target, not sum of monthly plans",
);
const season = monthlyDealerSummaryRows(
  data,
  months.map((month) => month.id),
  cell,
)[0];
assert.equal(season.allMonthsPlanAmount, 80);
assert.equal(season.allMonthsPlanNbv, 40);
assert.equal(season.actualAmount, 30);
const range = monthlyDealerSummaryRows(data, ["may", "june"], cell)[0];
assert.equal(range.planAmount, 45);
assert.equal(range.actualAmount, 30);
assert.equal(col("range", "salesAchievement").value(range), 30 / 45);
{
  // Planned Sales: only the sales of planned products count, against those products' plan.
  const productRow = (dealerId: string, productId: string, figures: Partial<DealerProductFinancialRow>): DealerProductFinancialRow => ({
    dealerId, name: dealerId, productId, productName: productId, nbvPercent: 50,
    planAmount: 0, planNbv: 0, actualAmount: 0, actualNbv: 0, actualQty: 0, seasonAmount: 0, seasonNbv: 0, ...figures,
  });
  const [planned, unsold] = dealerSummaryRows([
    productRow("planned", "A", { seasonAmount: 100, seasonNbv: 50, planAmount: 60, planNbv: 30, actualAmount: 80, actualNbv: 40 }),
    productRow("planned", "B", { seasonAmount: 50, seasonNbv: 25, actualAmount: 40, actualNbv: 20 }),
    productRow("planned", "C (unplanned)", { actualAmount: 60, actualNbv: 30 }),
    productRow("unsold", "A", { seasonAmount: 100, seasonNbv: 50, planAmount: 40, planNbv: 20 }),
  ], "", []).sort((a, b) => a.name.localeCompare(b.name));
  const plannedColumn = (layout: "season" | "month" | "range", key: "salesAchievement" | "nbvAchievement") =>
    getDealerSummaryColumns(layout, "planned").find((column) => column.key === key)!;
  // Season: A + B sold 120 of their 150 season plan; C's 60 is left out.
  assert.equal(plannedColumn("season", "salesAchievement").value(planned), 120 / 150);
  assert.equal(plannedColumn("season", "nbvAchievement").value(planned), 60 / 75);
  // Month / Range: only A has a monthly plan in the period: 80 sold against 60 planned (may pass 100%).
  for (const layout of ["month", "range"] as const) {
    assert.equal(plannedColumn(layout, "salesAchievement").value(planned), 80 / 60);
    assert.equal(plannedColumn(layout, "nbvAchievement").value(planned), 40 / 30);
  }
  // No sales of planned products → 0%, never 100%.
  assert.equal(plannedColumn("season", "salesAchievement").value(unsold), 0);
  assert.equal(plannedColumn("season", "nbvAchievement").value(unsold), 0);
  // Totals add the planned-product sales and plans across dealers.
  const plannedTotals = dealerFinancialTotals([planned, unsold]);
  assert.equal(plannedColumn("season", "salesAchievement").value(plannedTotals), 120 / 250);
  assert.equal(plannedColumn("month", "salesAchievement").value(plannedTotals), 80 / 100);
  // Missing actuals are shown as unavailable, not as a percentage.
  assert.equal(plannedColumn("season", "salesAchievement").available?.({ ...planned, actualSalesAvailable: false }), false);
}

const live = monthlyDealerSummaryRows(data, ["may"], () => ({ plan: 30 }))[0];
assert.equal(live.planAmount, 30);
assert.equal(live.allMonthsPlanAmount, 95);
assert.equal(live.seasonPlanAmount, 100);
assert.equal(
  JSON.stringify(data),
  stored,
  "summary must not rewrite editable month cells or saved actuals",
);
const negative = structuredClone(data);
negative.summaryDealers![0].products[0].monthly.june.saleAmount = -20;
assert.equal(
  col("month", "seasonSalesPending").value(monthlyDealerSummaryRows(negative, ["july"], cell)[0]),
  110,
  "returns increase the opening pending balance",
);

const financial: DealerProductFinancialRow = {
  dealerId: "d",
  name: "Dealer",
  productId: "p",
  productName: "Product",
  nbvPercent: 0.5,
  actualQty: 1,
  planAmount: 30,
  planNbv: 15,
  actualAmount: 20,
  actualNbv: 10,
  seasonAmount: 100,
  seasonNbv: 50,
  plannedAllMonthsAmount: 80,
  plannedAllMonthsNbv: 40,
  openingActualAmount: 10,
  openingActualNbv: 5,
};
const credit = (id: string, amount: number) => [
  {
    dealerId: "d",
    name: "Dealer",
    unavailable: false,
    notes: [
      {
        id,
        guid: id,
        date: "2026-05-01",
        monthKey: "2026-05",
        number: id,
        type: "Credit Note",
        amount,
      },
    ],
  },
];
const rows = dealerSummaryRows([financial], "", [], credit("current", -4), credit("prior", -2));
assert.equal(rows[0].actualAmount, 16);
assert.equal(rows[0].openingBalance!.actualAmount, 8);
assert.equal(col("month", "seasonSalesPending").value(rows[0]), 92);
assert.equal(col("month", "seasonNbvPending").value(rows[0]), 46);
assert.equal(col("season", "salesAchievement").value(rows[0]), 0.16);
const unknown = dealerSummaryRows(
  [financial],
  "",
  [],
  [],
  [{ dealerId: "d", name: "Dealer", unavailable: true, notes: [] }],
);
assert.equal(
  col("month", "seasonSalesPending").available!(unknown[0]),
  false,
  "unverified prior credits cannot fabricate a pending balance",
);
const priorCreditOnly = dealerSummaryRows([], "", [], [], credit("prior-only", -2));
assert.equal(
  priorCreditOnly[0].actualSalesAvailable,
  false,
  "an earlier credit cannot verify current-month zero sales",
);
assert.equal(dealerFinancialTotals(priorCreditOnly).actualSalesAvailable, false);
const unknownNbv = dealerSummaryRows([{ ...financial, openingNbvPending: true }], "", [], [], []);
assert.equal(col("month", "seasonNbvPending").available!(unknownNbv[0]), false);
const category = dealerSummaryRows(
  [financial],
  "half",
  [{ id: "half", name: "Half", nbvPercent: 0.5, notation: null, color: null }],
  credit("current", -4),
  credit("prior", -2),
);
assert.equal(category[0].actualAmount, 20);
assert.equal(
  col("month", "seasonSalesPending").value(category[0]),
  90,
  "category keeps the existing product-only credit policy",
);
const aggregate = dealerFinancialTotals(rows);
assert.equal(col("month", "seasonSalesPending").value(aggregate), 92);
assert.equal(col("season", "nbvAchievement").value(aggregate), 0.16);
const baseReport = {
  groupName: "MP",
  seasonName: "Kharif",
  monthlyMode: "AMOUNT",
  seasonalMode: "AMOUNT",
  filter: {
    buckets: ["approved"],
    view: "month",
    monthIds: ["may"],
    groupBy: "dealer",
    dealerSummary: true,
  },
  products: [],
  months: [],
  packSizes: [],
  officers: {
    total: 0,
    includedCount: 0,
    byBucket: { approved: [], submitted: [], draft: [] },
    excluded: [],
  },
  dealerProducts: [financial],
} satisfies GroupProductPlan;
const roundTrip = decodeGroupReport(JSON.parse(JSON.stringify(encodeGroupReport(baseReport))))
  .dealerProducts![0];
assert.equal(roundTrip.seasonNbv, 50);
assert.equal(roundTrip.plannedAllMonthsNbv, 40);
assert.equal(roundTrip.openingActualAmount, 10);
const tableLoad = testLoader({
  "@/features/dealers/dealer-name-ui": {
    DealerName: ({ name }: { name: string }) => <span>{name}</span>,
  },
  "@/features/dealers/dealer-table-ui": {
    DealerTableBody: ({ children }: { children: React.ReactNode }) => <tbody>{children}</tbody>,
  },
});
const { DealerFinancialSummaryTable } = tableLoad<
  typeof import("./dealer-financial-summary-table")
>("src/features/planning/dealer-financial-summary-table.tsx");
const plannedMarkup = renderToStaticMarkup(
  <DealerFinancialSummaryTable
    rows={rows}
    layout="month"
    comparison="planned"
    onComparisonChange={() => {}}
    sort={{ key: "salesAchievement", direction: "ascending" }}
    onSort={() => {}}
  />,
);
assert.match(plannedMarkup, /aria-sort="ascending"[^>]*>.*Sort by Sales Achv % descending/);
assert.match(plannedMarkup, /<button[^>]*><span>NBV Achv %<span[^>]*>Planned NBV/);
for (const layout of ["season", "month", "range"] as const) {
  const columns = getDealerSummaryColumns(layout);
  assert.equal(columns.length, layout === "range" ? 6 : 8);
  const html = renderToStaticMarkup(<DealerFinancialSummaryTable rows={rows} layout={layout} />);
  for (const column of columns) assert.ok(html.includes(column.label));
  const { workbook } = buildGroupPlanWorkbook(XLSX, {
    view: "dealer",
    layout,
    rows,
    group: "MP",
    season: "Kharif",
    period: layout,
    officer: "All",
    plans: "Approved",
    category: "All",
  });
  const cells = XLSX.utils.sheet_to_json<unknown[]>(workbook.Sheets["Territory Plan"], {
    header: 1,
  });
  assert.deepEqual(
    cells.find((row) => row[0] === "Dealer" && typeof row[1] === "string"),
    ["Dealer", ...columns.map((column) => column.label)],
  );
  assert.deepEqual(
    cells.find((row) => row[0] === "Total")!.slice(1),
    columns.map((column) => column.value(aggregate)),
  );
}
console.log(
  "Dealer Summary layouts, opening ₹100/₹90/₹70, frozen targets, live monthly plans, recorded actual values, returns/credits, missing evidence, category, totals/achievement/export and transport: PASS",
);

async function monthlySourceChecks() {
  const line = {
    id: "line",
    productId: "p",
    product: { name: "Product", rate: 9, nbvPercent: 0.8 },
    rateSnapshot: 1,
    nbvPercentSnapshot: 0.5,
    inputMode: "AMOUNT",
    inputValue: 100,
    packs: [],
    monthlyEntries: months.map((month) => ({
      seasonMonthId: month.id,
      planQty: 0,
      saleQty: 0,
      planValue: product.monthly[month.id as keyof typeof product.monthly].plan,
      saleValue: product.monthly[month.id as keyof typeof product.monthly].saleAmount,
    })),
  };
  const future = {
    ...line,
    id: "future",
    inputValue: 0,
    monthlyEntries: [{ seasonMonthId: "july", planQty: 0, saleQty: 0, planValue: 5, saleValue: 0 }],
  };
  let authorized = false;
  const prisma = {
    seasonPlan: {
      findUnique: async () => ({
        id: "plan",
        seasonId: "season",
        officerId: "officer",
        status: "APPROVED",
        isActiveVersion: true,
      }),
    },
    monthlyPlan: {
      findUnique: async () => ({
        id: "mp",
        seasonPlanId: "plan",
        seasonMonthId: "may",
        officerId: "officer",
        status: "APPROVED",
        lifecycleState: "ACTIVE",
        lifecycleFromParent: false,
        seasonPlan: { seasonId: "season", officerId: "officer", lifecycleState: "ACTIVE" },
      }),
    },
    season: {
      findUnique: async () => ({
        name: "Kharif",
        year: 2026,
        monthlyMode: "AMOUNT",
        startMonth: 4,
        startYear: 2026,
        endMonth: 7,
        endYear: 2026,
        months: [...months, { ...months[0], id: "retained-nov", calendarMonth: 11 }],
      }),
    },
    planDealer: {
      findMany: async () => [
        {
          dealerId: "d",
          dealer: {
            name: "Dealer",
            mobile: null,
            village: null,
            tehsil: null,
            district: null,
            address: null,
          },
          lines: [line, future],
        },
      ],
    },
    seasonMonth: {
      findUnique: async () => months[1],
      findMany: async () => [...months, { ...months[0], id: "retained-nov", calendarMonth: 11 }],
    },
    monthlyPlanDealer: { findMany: async () => [] },
    user: { findUnique: async () => ({ groupId: "group", name: "Officer" }) },
    monthlyEntry: {
      findMany: async () => line.monthlyEntries.map((entry) => ({ ...entry, planLineId: "line" })),
    },
  };
  const load = testLoader({
    "@/lib/prisma": { prisma },
    "@/lib/http": { ApiError: TestApiError },
    "@/lib/scope": {
      assertOfficerInScope: async (_ctx: unknown, id: string) => {
        assert.equal(id, "officer");
        authorized = true;
      },
      isPlanOwner: () => false,
    },
    "@/lib/plan-row-lock.server": {},
    "@/features/notifications/service.server": {},
    "@/lib/validations/planning": {},
    "@/lib/dealer-resolver": {},
    "@/lib/audit": {},
    "@/features/assignments/service.server": {},
    "@/features/users/catalogue.server": { clearanceMapForGroup: async () => new Map() },
    "@/features/products/merge.server": {
      loadEffectiveProduct: async () => ({ effId: (id: string) => id, meta: () => null }),
    },
    "@/lib/dealer-display-name.server": { loadDealerAliasNameMap: async () => new Map() },
    "./planning-state.server": {},
    "./lifecycle.server": {
      isHiddenFromOfficer: () => false,
      isHiddenByArchivedParent: () => false,
    },
  });
  const { getMonthlyPlan } = load<typeof import("./monthly-plan.server")>(
    "src/features/planning/monthly-plan.server.ts",
  );
  const read = await getMonthlyPlan(
    { userId: "admin", username: "admin", role: "SUPER_ADMIN", groupId: null },
    "mp",
  );
  assert.equal(authorized, true);
  assert.equal(read.months.length, 1);
  assert.equal(read.months[0].id, "may");
  assert.equal(
    read.dealers[0].products.length,
    1,
    "a future-only line must not enter the editable current-month planner",
  );
  assert.equal(Object.keys(read.dealers[0].products[0].monthly).join(","), "may");
  assert.equal(
    read.summaryMonths.map((month) => month.id).join(","),
    "april,may,june,july",
    "configured duration excludes retained historical months",
  );
  assert.equal(
    read.summaryDealers[0].products.length,
    2,
    "full-season summary includes future monthly lines",
  );
  const summary = monthlyDealerSummaryRows(read, ["may"], cell)[0];
  assert.equal(summary.seasonPlanAmount, 100);
  assert.equal(summary.seasonPlanNbv, 50, "frozen line NBV wins over changed master");
  assert.equal(summary.allMonthsPlanAmount, 85);
  assert.equal(summary.actualAmount, 10);
  assert.equal(col("month", "seasonSalesPending").value(summary), 100);
  const { getMonthly } = load<typeof import("./monthly.server")>(
    "src/features/planning/monthly.server.ts",
  );
  const legacy = await getMonthly(
    { userId: "admin", username: "admin", role: "SUPER_ADMIN", groupId: null },
    "plan",
  );
  assert.equal(legacy.months.length, 5, "legacy edit calendar is preserved");
  assert.equal(legacy.summaryMonths.length, 4, "legacy summary follows configured season bounds");
  console.log(
    "Monthly summary source: authorized full configured season, snapshot targets, future-line summary inclusion and unchanged one-month planner: PASS",
  );
}
void monthlySourceChecks().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
