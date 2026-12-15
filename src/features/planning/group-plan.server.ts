import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import "server-only";

import { configuredSeasonMonths } from "./group-report-period";
import { SEASON_MONTH_ORDER, calendarRows } from "@/lib/season-calendar";
import { Role, PlanStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { territoryScope } from "./territory-access";
import { ApiError, type AuthContext } from "@/lib/http";
import { figuresForMode, nbv as calcNbv, isQuantityMode, type PlanningMode } from "@/lib/calc";
import { clearanceMapForGroup } from "@/features/users/catalogue.server";
import { loadEffectiveProduct } from "@/features/products/merge.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { getCurrentOwnerByDealer } from "@/lib/scope";
import { isCurrentlyOwnedBy } from "@/lib/dealer-ownership";
import { compareSalesPlans, includesTerritorySale, isSeasonalPlanMember, seasonalBucketByDealer } from "./territory-sales";
import { deriveTerritoryPlanMetrics } from "./group-plan-metrics";
import type { DealerProductFinancialRow } from "./group-dealer-summary";
import type { PlanSplit } from "./product-plan-views";
import { isExcludedSalesProduct } from "@/lib/sales-reporting-products";
import { salesPartyNames } from "@/features/tally/sales-party-names";
import type { DealerCreditRecord } from "./dealer-credit-adjustments";
import { salesProductReview } from "@/features/tally/sales-product-review";
import { recordedLedgerAmounts } from "@/lib/tally-ledger-amounts";
import { salesSyncEnabled } from "@/features/tally/rollout";

function num(d: unknown): number {
  return typeof d === "object" && d !== null ? Number(d.toString()) : Number(d);
}

/**
 * Territory (Group) Product Plan — READ-ONLY analytics. It aggregates the EXISTING plans of every Sales
 * Officer in a group, using the SAME mode-aware calc engine (`figuresForMode` / `nbv`) as the per-officer
 * Product Plan. It never writes.
 *
 * State model (discovered from the app's own constants, NOT assumed):
 *   - Approved  = SeasonPlan/MonthlyPlan.status ∈ {APPROVED}
 *   - Submitted = status ∈ {PENDING_RM, PENDING_ADMIN}          (the app's PENDING set)
 *   - Draft     = status ∈ {DRAFT, RETURNED, REJECTED}          (the app's EDITABLE set)
 *
 * Which DEALERS a status filter shows is decided by SEASONAL plans only (`seasonalBucketByDealer`): with
 * Approved ticked, only dealers in an approved seasonal plan appear, and their sales count in every month of
 * the period whatever that month's monthly plan status. Unplanned adds every dealer not in an approved
 * seasonal plan. Plan FIGURES keep their own plan's status:
 *   - Seasonal Total  → one approved version per dealer, and the latest submitted or draft plan per officer.
 *   - Specific Month / Month Range / Planned (All Months) → MONTHLY plan quantities count only when that
 *                       month's MonthlyPlan.status is in the selected bucket AND the dealer is selected.
 *
 * Single source of truth: every value is emitted as an atomic `Contribution` (officer→dealer→plan[→month]).
 * A product's `total` and `byBucket` totals are the SUM of its contributions, so the drawer breakdown and
 * the grid total are the same numbers by construction (no second aggregation path).
 */

export type StatusBucket = "approved" | "submitted" | "draft";
export const ALL_BUCKETS: StatusBucket[] = ["approved", "submitted", "draft"];
// The single source of the status→bucket mapping, discovered from the app's EDITABLE/PENDING constants.
// Shared by Territory Product Plan AND Territory Recovery (both use the same PlanStatus workflow).
export const BUCKET_STATUSES: Record<StatusBucket, PlanStatus[]> = {
  approved: [PlanStatus.APPROVED],
  submitted: [PlanStatus.PENDING_RM, PlanStatus.PENDING_ADMIN],
  draft: [PlanStatus.DRAFT, PlanStatus.RETURNED, PlanStatus.REJECTED],
};
export function bucketOfStatus(status: string): StatusBucket | null {
  for (const b of ALL_BUCKETS) if ((BUCKET_STATUSES[b] as string[]).includes(status)) return b;
  return null;
}

export interface GroupPlanFilter {
  buckets: StatusBucket[];
  includeUnplanned?: boolean;
  view: "total" | "month" | "range";
  monthIds: string[];
  fromMonthId?: string;
  toMonthId?: string;
  groupBy?: "dealer";
  stateIds?: string[];
  financialYear?: number;
  calendarFrom?: string;
  calendarTo?: string;
  dealerPlan?: boolean;
  dealerSummary?: boolean;
  // Product Plan "Plan View": attach each product's Planned / Unplanned split to the report.
  productView?: "plan";
  planDealerId?: string;
  // Internal report scope; callers resolve these from the authorized calendar, never raw query data.
  calendarMonths?: GroupProductPlan["months"];
  noSeasonTargets?: boolean;
  collectCalendarActuals?: boolean;
  officerId?: string; // optional: restrict the whole aggregation to ONE Sales Officer in the group
  // Season Baseline mode. "approved" (default) → the 5 Season columns always use APPROVED seasonal +
  // APPROVED monthly plans regardless of the selected buckets. "filters" → they follow the selected buckets.
  // Either way the period columns (This Period / Financials) always follow the selected buckets + view.
  seasonMetrics?: "approved" | "filters";
}

export interface Contribution {
  bucket: StatusBucket;
  officerId: string;
  officerName: string;
  dealerId: string;
  dealerName: string;
  planId: string;
  planType: "SEASONAL" | "MONTHLY";
  version: number;
  status: string;
  monthId: string | null;
  monthName: string | null;
  qty: number;
  amount: number;
  nbv: number;
}
export interface BucketTotal {
  qty: number;
  amount: number;
  nbv: number;
  officerCount: number;
}
export interface GroupProductRow {
  productId: string;
  productName: string;
  nbvPending?: boolean;
  reviewNotice?: string;
  seasonSalesUnits?: { unit: string; quantity: number }[];
  periodSalesUnits?: { unit: string; quantity: number }[];
  technicalName: string | null;
  rate: number;
  nbvPercent: number;
  isClearance: boolean; // group-specific clearance flag (this group's catalogue)
  clearanceQty: number | null;
  // SEASON BASELINE (complete season; respects season+officer+scope; uses APPROVED plans by default, or
  // the selected buckets when seasonMetrics="filters"). NEVER changes with the period selector.
  seasonQty: number; // total seasonal plan qty
  plannedAllMonths: number; // qty distributed into monthly plans across ALL months (gated per month)
  remaining: number; // plannedAllMonths − seasonQty (Territory Plan business rule)
  seasonSales: number; // all-months sold qty for the season
  pendingSales: number; // seasonSales − seasonQty (Territory Plan business rule)
  // Season Baseline amounts (for the "Show Amounts" toggle) — same source, amount instead of qty.
  seasonAmount: number;
  plannedAllMonthsAmount: number;
  remainingAmount: number;
  seasonSalesAmount: number;
  pendingAmount: number;
  // PERIOD-LEVEL (respond to Seasonal Total / Specific Month / Month Range). `total` = This Period Plan
  // (qty/amount/nbv → Planned Amount/NBV); `actual` = This Period Sold (qty/amount/nbv → Actual Amount/NBV).
  total: { qty: number; amount: number; nbv: number };
  actual: { qty: number; amount: number; nbv: number };
  byBucket: Record<StatusBucket, BucketTotal>;
  contributions: Contribution[];
  // Product-detail drawer dataset: ONE row per (bucket, officer, dealer) carrying all three synchronized
  // measures. Built from the baseline (Approved by default) seasonal plans + their monthly actuals, so it
  // sums to the grid's season columns. The drawer's metric switcher just picks which triple to display.
  drawer: DrawerContribution[];
  // Product Plan "Plan View" only: this product split by whether the dealer holds a seasonal target.
  planSplit?: PlanSplit;
}
export interface DrawerMeasure { qty: number; amount: number; nbv: number }
export interface DrawerContribution {
  bucket: StatusBucket | "unplanned"; officerId: string; officerName: string; dealerId: string; dealerName: string;
  seasonPlan: DrawerMeasure;   // approved seasonal plan figures
  seasonSales: DrawerMeasure;  // TOTAL actual sales for the whole season
  periodSales: DrawerMeasure;  // actual sales for the currently selected Territory Plan period
}
export interface OfficerRef {
  id: string;
  name: string;
}
export interface GroupOfficerBreakdown {
  total: number;
  includedCount: number;
  byBucket: Record<StatusBucket, OfficerRef[]>;
  excluded: { id?: string; name: string; reason: string }[];
  withUnplannedSales?: OfficerRef[];
  withUnplannedRecovery?: OfficerRef[];
}
export interface CalendarActual {
  monthKey: string; dealerId: string; productId: string;
  qty: number; amount: number; nbv: number;
  season: boolean; period: boolean; nbvPending?: boolean;
  units: { unit: string; quantity: number }[];
}
export interface GroupProductPlan {
  groupName: string;
  seasonName: string;
  monthlyMode: PlanningMode;
  seasonalMode: PlanningMode;
  filter: GroupPlanFilter;
  officers: GroupOfficerBreakdown;
  months: { id: string; name: string; order: number; calendarMonth?: number | null; calendarYear?: number | null }[];
  packSizes: { id: string; name: string }[];
  products: GroupProductRow[];
  dealerProducts?: DealerProductFinancialRow[];
  dealerOptions?: { id: string; name: string }[];
  dealerCredits?: DealerCreditRecord[];
  openingDealerCredits?: DealerCreditRecord[];
  dealerSummaryLayout?: "season" | "month" | "range";
  openingBalanceAvailable?: boolean;
  creditDealerProducts?: DealerProductFinancialRow[];
  dealerBillScope?: { snapshotId: string; monthKey: string }[];
  dealerBillHistoryIncomplete?: boolean;
  calendarActuals?: CalendarActual[];
  calendarCredits?: { guid: string; observedAt: string; snapshotId: string; noteId: string | null }[];
}

const emptyBucketTotals = (): Record<StatusBucket, BucketTotal> => ({
  approved: { qty: 0, amount: 0, nbv: 0, officerCount: 0 },
  submitted: { qty: 0, amount: 0, nbv: 0, officerCount: 0 },
  draft: { qty: 0, amount: 0, nbv: 0, officerCount: 0 },
});

type SeasonPlanRow = { id: string; officerId: string; version: number; status: string; isActiveVersion: boolean };

export async function getGroupProductPlan(ctx: AuthContext, groupId: string, seasonId: string, filter: GroupPlanFilter, billDealerId?: string): Promise<GroupProductPlan> {
  // Admin: any state. Regional Manager: own state. Sales Officer: own state, own figures only.
  const scoped = territoryScope(ctx, groupId);
  if (scoped.officerId) filter = { ...filter, officerId: scoped.officerId };
  const includeUnplanned = filter.includeUnplanned === true;
  // Sales sources, in order: a verified Tally Sales month (with bills and credit notes) for the dealers it
  // covers, then the uploaded Sales Register month, then older plan-line actuals.
  const tallySales = salesSyncEnabled();
  const buckets = filter.buckets.length || includeUnplanned ? filter.buckets : (["approved"] as StatusBucket[]);
  const selected = new Set(buckets);

  const [group, season, packSizes] = (await Promise.all([
    prisma.userGroup.findUnique({ where: { id: groupId }, select: { name: true } }),
    prisma.season.findUnique({
      where: inOpenPlanningPeriod("season", { id: seasonId }),
      select: { startMonth: true, startYear: true, endMonth: true, endYear: true, name: true, year: true, seasonalMode: true, monthlyMode: true, months: { where: { status: "OPEN" }, orderBy: SEASON_MONTH_ORDER, select: { id: true, name: true, order: true, calendarMonth: true, calendarYear: true } } },
    }),
    prisma.packSize.findMany({ where: { isActive: true, isPlanning: true }, orderBy: { displayOrder: "asc" }, select: { id: true, name: true } }),
  ])) as [
    { name: string } | null,
    { name: string; year: number; seasonalMode: string | null; monthlyMode: string | null; months: { id: string; name: string; order: number; calendarMonth?: number | null; calendarYear?: number | null }[] } | null,
    { id: string; name: string }[],
  ];
  if (!group) throw new ApiError(404, "Group not found");
  if (!season) throw new ApiError(404, "Season not found");

  season.months = filter.calendarMonths ?? configuredSeasonMonths(season);
  const monthlyMode = (season.monthlyMode ?? "PACK_SIZE") as PlanningMode;
  const seasonalMode = (season.seasonalMode ?? "PACK_SIZE") as PlanningMode;
  const monthNameById = new Map(season.months.map((m) => [m.id, m.name] as const));
  const monthKeyById = new Map(season.months.map(month => [month.id, month.calendarYear && month.calendarMonth ? `${month.calendarYear}-${String(month.calendarMonth).padStart(2,"0")}` : month.id]));
  const todayParts = new Intl.DateTimeFormat("en-IN", { timeZone: "Asia/Kolkata", year: "numeric", month: "2-digit" }).formatToParts(new Date());
  const currentMonthKey = `${todayParts.find(part => part.type === "year")!.value}-${todayParts.find(part => part.type === "month")!.value}`;
  const months = calendarRows(season.months);
  const firstMonth = months[0];
  const lastMonth = months.at(-1);
  const fromMonth = months.find((month) => month.id === filter.fromMonthId) ?? firstMonth;
  const toMonth = months.find((month) => month.id === filter.toMonthId) ?? lastMonth;
  let monthIds = filter.monthIds;
  if (filter.fromMonthId !== undefined && fromMonth && toMonth) {
    if (filter.view === "month") monthIds = [fromMonth.id];
    if (filter.view === "range") {
      const start = Math.min(fromMonth.order, toMonth.order);
      const end = Math.max(fromMonth.order, toMonth.order);
      monthIds = months.filter((month) => month.order >= start && month.order <= end).map((month) => month.id);
    }
  }
  const base = { groupName: group.name, seasonName: `${season.name} ${season.year}`, monthlyMode, seasonalMode, months, packSizes, filter: { ...filter, buckets, includeUnplanned, monthIds } };

  // Contributors to a state's Territory Plan = every Sales Officer in the group PLUS the group's own
  // Regional Manager (the RM also plans their own dealers). The groupId constraint stays, so an officerId
  // outside this group (or an RM probing another group's officer) simply matches nothing — no leakage.
  const officers = (await prisma.user.findMany({
    where: { groupId, role: { in: [Role.SALES_OFFICER, Role.REGIONAL_MANAGER] }, isActive: true, ...(filter.officerId ? { id: filter.officerId } : {}) },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  })) as OfficerRef[];
  const officerName = new Map(officers.map((o) => [o.id, o.name] as const));

  const emptyOfficers = (): GroupOfficerBreakdown => ({
    total: officers.length,
    includedCount: 0,
    byBucket: { approved: [], submitted: [], draft: [] },
    excluded: officers.map((o) => ({ name: o.name, reason: "No plan or sales for this selection" })),
  });
  if (officers.length === 0) return { ...base, officers: emptyOfficers(), products: [] };

  // Every ACTIVE-lifecycle seasonal plan (all versions/statuses) for these officers this season.
  const seasonPlans = (await prisma.seasonPlan.findMany({
    where: inOpenPlanningPeriod("seasonPlan", { seasonId, officerId: { in: officers.map((o) => o.id) }, planningType: "SEASONAL", lifecycleState: "ACTIVE" }),
    select: { id: true, officerId: true, version: true, status: true, isActiveVersion: true },
    orderBy: { version: "desc" },
  })) as SeasonPlanRow[];
  const planById = new Map(seasonPlans.map((p) => [p.id, p] as const));

  // One representative plan per (officer, bucket). Plans are pre-sorted version DESC, so the first match
  // per officer per bucket is the "latest" (and the approved one prefers the active version).
  const repByOfficerBucket = new Map<string, SeasonPlanRow>();
  for (const p of seasonPlans) {
    const b = bucketOfStatus(p.status);
    if (!b) continue;
    const key = `${p.officerId}:${b}`;
    const existing = repByOfficerBucket.get(key);
    if (!existing) repByOfficerBucket.set(key, p);
    else if (b === "approved" && p.isActiveVersion && !existing.isActiveVersion) repByOfficerBucket.set(key, p); // prefer active approved
  }
  const repPlanBucket = new Map<string, StatusBucket>(); // representative planId -> its bucket (selected only)
  for (const [key, p] of repByOfficerBucket) {
    const b = key.split(":")[1] as StatusBucket;
    if (selected.has(b)) repPlanBucket.set(p.id, b);
  }
  // Season Baseline buckets: APPROVED by default (management baseline), or the selected buckets when the
  // caller chose "Follow Selected Filters". These drive ONLY the 5 Season Baseline columns (+ amounts).
  const baselineBuckets: Set<StatusBucket> = filter.seasonMetrics === "filters" ? selected : new Set<StatusBucket>(["approved"]);
  const classifyPlanView = filter.productView === "plan" && !filter.noSeasonTargets;
  const approvedPlanIds = new Set(filter.noSeasonTargets ? [] : seasonPlans.filter(plan => plan.status === "APPROVED").map(plan => plan.id));
  const baselineRepIds = new Set<string>(); // representative seasonal plan ids for the baseline buckets
  for (const [key, p] of repByOfficerBucket) {
    const b = key.split(":")[1] as StatusBucket;
    if (!filter.noSeasonTargets && baselineBuckets.has(b)) baselineRepIds.add(p.id);
  }

  // Product Merge (Phase 12): resolve each line's product to its EFFECTIVE (survivor) identity so a
  // merged source (e.g. TAANDAB) aggregates into its survivor (TANDAB) as ONE territory row. Figures
  // are still computed per line with the line's own snapshot rate and summed, so combined amounts equal
  // the sum of the sources' amounts. Display metadata (name/technical/rate/NBV%) is the survivor's.
  const eff = await loadEffectiveProduct();

  const productRows = new Map<string, GroupProductRow>();
  const contributions: Contribution[] = [];
  const ensureRow = (l: { productId: string; product: { name: string; technicalName: string | null; rate: unknown; nbvPercent: unknown } }): GroupProductRow => {
    const effId = eff.effId(l.productId);
    const m = eff.meta(effId);
    let row = productRows.get(effId);
    if (!row) {
      row = {
        productId: effId,
        productName: m?.name ?? l.product.name,
        technicalName: m?.technicalName ?? l.product.technicalName,
        rate: m?.rate ?? num(l.product.rate),
        nbvPercent: m?.nbvPercent ?? num(l.product.nbvPercent),
        isClearance: false,
        clearanceQty: null,
        seasonQty: 0,
        plannedAllMonths: 0,
        remaining: 0,
        seasonSales: 0,
        pendingSales: 0,
        seasonAmount: 0,
        plannedAllMonthsAmount: 0,
        remainingAmount: 0,
        seasonSalesAmount: 0,
        pendingAmount: 0,
        total: { qty: 0, amount: 0, nbv: 0 },
        actual: { qty: 0, amount: 0, nbv: 0 },
        byBucket: emptyBucketTotals(),
        contributions: [],
        drawer: [],
      };
      productRows.set(effId, row);
    }
    return row;
  };

  // Drawer dataset accumulator: productId → key(`bucket:officer:dealer`) → DrawerContribution.
  const drawerByProduct = new Map<string, Map<string, DrawerContribution>>();
  const ensureDrawer = (productId: string, bucket: DrawerContribution["bucket"], officerId: string, dealerId: string, dealerName: string): DrawerContribution => {
    let m = drawerByProduct.get(productId);
    if (!m) { m = new Map(); drawerByProduct.set(productId, m); }
    const key = `${bucket}:${officerId}:${dealerId}`;
    let dc = m.get(key);
    if (!dc) {
      dc = { bucket, officerId, officerName: officerName.get(officerId) ?? officerId, dealerId, dealerName,
        seasonPlan: { qty: 0, amount: 0, nbv: 0 }, seasonSales: { qty: 0, amount: 0, nbv: 0 }, periodSales: { qty: 0, amount: 0, nbv: 0 } };
      m.set(key, dc);
    }
    return dc;
  };
  const addContribution = (row: GroupProductRow, c: Contribution) => {
    row.contributions.push(c);
    contributions.push(c);
    row.total.qty += c.qty;
    row.total.amount += c.amount;
    row.total.nbv += c.nbv;
    const bt = row.byBucket[c.bucket];
    bt.qty += c.qty;
    bt.amount += c.amount;
    bt.nbv += c.nbv;
  };

  const valueMonthly = !isQuantityMode(monthlyMode);
  const selectedMonthSet = new Set(monthIds.filter((id) => monthNameById.has(id)));
  const dealerView = filter.groupBy === "dealer";
  const dealerProducts = new Map<string, DealerProductFinancialRow>();
  const calendarActuals: CalendarActual[] = [];
  const calendarCredits: NonNullable<GroupProductPlan["calendarCredits"]> = [];
  const officersByBucket: Record<StatusBucket, Set<string>> = { approved: new Set(), submitted: new Set(), draft: new Set() };
  function dealerFinancials(dealer: { id: string; name: string }, product: GroupProductRow) {
    const key = `${dealer.id}:${product.productId}`;
    let row = dealerProducts.get(key);
    if (!row) {
      row = {
        dealerId: dealer.id, name: dealer.name,
        productId: product.productId, productName: product.productName, nbvPercent: product.nbvPercent,
        planAmount: 0, planNbv: 0, actualQty: 0, actualAmount: 0, actualNbv: 0,
        seasonQty: 0, seasonAmount: 0, seasonNbv: 0, plannedAllMonths: 0, plannedAllMonthsAmount: 0, plannedAllMonthsNbv: 0, seasonSales: 0, seasonSalesAmount: 0, planQty: 0,
      };
      dealerProducts.set(key, row);
    }
    return row;
  }
  const isTotal = filter.view === "total";
  const excludedProduct = (line: Parameters<typeof ensureRow>[0]) =>
    isExcludedSalesProduct(line.product.name) ||
    isExcludedSalesProduct(eff.meta(eff.effId(line.productId))?.name ?? "");

  // Seasonal plans supply dealer membership, season baselines and Seasonal Total figures.
  const approvedByDealer = new Map<string, SeasonPlanRow>();
  const repIds = [...new Set([...baselineRepIds, ...repPlanBucket.keys(), ...approvedPlanIds])];
  if (repIds.length > 0) {
    const planDealers = (await prisma.planDealer.findMany({
      where: { seasonPlanId: { in: repIds }, dealer: { isActive: true, deletedAt: null, status: { not: "DEFAULTER" } } },
      select: {
        seasonPlanId: true,
        noPlan: true,
        fromMonthlyPlan: true,
        dealer: { select: { id: true, name: true } },
        lines: {
          select: {
            productId: true,
            inputMode: true,
            isAdditional: true,
            isAutoAdded: true,
            inputValue: true,
            rateSnapshot: true,
            nbvPercentSnapshot: true,
            product: { select: { name: true, technicalName: true, rate: true, nbvPercent: true } },
            packs: { select: { quantity: true } },
            monthlyEntries: { select: { seasonMonthId: true, saleQty: true, saleValue: true } },
          },
        },
      },
    })) as {
      seasonPlanId: string;
      noPlan: boolean;
      fromMonthlyPlan: boolean;
      dealer: { id: string; name: string };
      lines: {
        productId: string;
        inputMode: string | null;
        isAdditional: boolean;
        isAutoAdded: boolean;
        inputValue: unknown;
        rateSnapshot: unknown;
        nbvPercentSnapshot: unknown;
        product: { name: string; technicalName: string | null; rate: unknown; nbvPercent: unknown };
        packs: { quantity: number }[];
        monthlyEntries: { seasonMonthId: string; saleQty: unknown; saleValue: unknown }[];
      }[];
    }[];

    // CURRENT-OWNERSHIP filter: skip a plan's dealer that no longer belongs to that plan's officer (reassigned
    // away). This prevents a reassigned dealer from appearing — and being counted — under its OLD officer.
    // Historical PlanDealer rows are preserved; they are just excluded from this current-ownership aggregation.
    const seasonalOwnerByDealer = await getCurrentOwnerByDealer(planDealers.map((pd) => pd.dealer.id));
    const ownedMembers = planDealers.filter(pd => {
      const plan = planById.get(pd.seasonPlanId);
      return plan && isCurrentlyOwnedBy(seasonalOwnerByDealer.get(pd.dealer.id), plan.officerId)
        && isSeasonalPlanMember({ ...pd, lines: pd.lines.filter(line => !excludedProduct(line)) });
    });
    // Every approved version can qualify a dealer. Use one version per dealer for plan figures.
    for (const pd of ownedMembers) {
      if (!approvedPlanIds.has(pd.seasonPlanId)) continue;
      const plan = planById.get(pd.seasonPlanId)!;
      const previous = approvedByDealer.get(pd.dealer.id);
      if (!previous || compareSalesPlans(plan, previous) < 0) approvedByDealer.set(pd.dealer.id, plan);
    }
    for (const pd of ownedMembers) {
      const plan = planById.get(pd.seasonPlanId)!;
      const preferred = approvedByDealer.get(pd.dealer.id)?.id === plan.id;
      const isBaseline = plan.status === "APPROVED" ? preferred && baselineBuckets.has("approved") : baselineRepIds.has(plan.id);
      const periodBucket = plan.status === "APPROVED"
        ? (preferred && selected.has("approved") ? "approved" : undefined)
        : repPlanBucket.get(plan.id);
      const markApprovedProducts = approvedPlanIds.has(plan.id) &&
        (classifyPlanView || (preferred && filter.dealerSummary && selected.has("approved")));
      const inPeriod = isTotal && !!periodBucket;
      for (const l of pd.lines) {
        const approvedProduct = markApprovedProducts && !l.isAdditional && !l.isAutoAdded;
        if ((!isBaseline && !inPeriod && !approvedProduct) || excludedProduct(l)) continue;
        const row = ensureRow(l);
        if (approvedProduct) dealerFinancials(pd.dealer, row).approvedSeasonProduct = true;
        if (classifyPlanView && inPeriod) dealerFinancials(pd.dealer, row);
        // Snapshot-first pricing (frozen on the line) with live-Master fallback.
        const rate = num(l.rateSnapshot ?? l.product.rate);
        const nbvPct = num(l.nbvPercentSnapshot ?? l.product.nbvPercent);
        const lineMode = (l.inputMode as PlanningMode | null) ?? "PACK_SIZE";
        const input = lineMode === "PACK_SIZE" ? l.packs.reduce((s, pk) => s + pk.quantity, 0) : l.inputValue !== null ? num(l.inputValue) : 0;
        const fig = figuresForMode(lineMode, input, rate, nbvPct);
        // Season Baseline (qty + amount) — from the baseline representative plans.
        if (isBaseline) {
          const dealerBaseline = filter.collectCalendarActuals ? dealerFinancials(pd.dealer, row) : undefined;
          if (dealerBaseline) { dealerBaseline.seasonQty! += fig.totalQty ?? 0; dealerBaseline.seasonAmount! += fig.amount ?? 0; dealerBaseline.seasonNbv! += fig.nbv ?? 0; }
          row.seasonQty += fig.totalQty ?? 0;
          row.seasonAmount += fig.amount ?? 0;
          // Drawer dataset (per officer+dealer): season plan, whole-season sales, and selected-period sales.
          const dBucket = bucketOfStatus(plan.status);
          if (dBucket) {
            const dc = ensureDrawer(row.productId, dBucket, plan.officerId, pd.dealer.id, pd.dealer.name);
            dc.seasonPlan.qty += fig.totalQty ?? 0; dc.seasonPlan.amount += fig.amount ?? 0; dc.seasonPlan.nbv += fig.nbv ?? 0;
          }
        }
        // Period columns (Seasonal-Total view) — from the selected-bucket representative plans.
        if (isTotal && periodBucket) {
          addContribution(row, {
            bucket: periodBucket, officerId: plan.officerId, officerName: officerName.get(plan.officerId) ?? plan.officerId,
            dealerId: pd.dealer.id, dealerName: pd.dealer.name, planId: plan.id, planType: "SEASONAL",
            version: plan.version, status: plan.status, monthId: null, monthName: null,
            qty: fig.totalQty ?? 0, amount: fig.amount ?? 0, nbv: fig.nbv ?? 0,
          });
        }
      }
    }
  }

  // ===== SEASON-LEVEL · MONTHLY pass (ALWAYS runs). Every month's MonthlyPlan gated by its OWN status
  // bucket → Planned (All Months) for every product (sum across ALL months). In Month/Range view this
  // SAME pass also emits the period columns from the SELECTED months. Reuses figuresForMode / calcNbv.
  const allPlanIds = seasonPlans.map((p) => p.id);
  const [monthlyPlans, monthlyDealers] = await Promise.all([
    prisma.monthlyPlan.findMany({
      where: inOpenPlanningPeriod("monthlyPlan", { seasonPlanId: { in: allPlanIds } }),
      select: { seasonPlanId: true, seasonMonthId: true, status: true },
    }),
    prisma.planDealer.findMany({
        where: { seasonPlanId: { in: allPlanIds }, dealer: { deletedAt: null } },
        select: {
          seasonPlanId: true,
          noPlan: true,
          fromMonthlyPlan: true,
          dealer: { select: { id: true, name: true, isActive: true, status: true } },
          lines: {
            select: {
              productId: true,
              isAdditional: true,
              isAutoAdded: true,
              rateSnapshot: true,
              nbvPercentSnapshot: true,
              product: { select: { name: true, technicalName: true, rate: true, nbvPercent: true } },
              monthlyEntries: { select: { seasonMonthId: true, planQty: true, saleQty: true, planValue: true, saleValue: true } },
            },
          },
        },
    }),
  ]);
  const monthlyOwnerByDealer = await getCurrentOwnerByDealer(monthlyDealers.map((pd) => pd.dealer.id));
  // Approved membership is recorded across versions above. The other buckets use their representative plans.
  const repPlanStatus = new Map<string, StatusBucket>();
  for (const [key, p] of repByOfficerBucket) {
    const bucket = key.split(":")[1] as StatusBucket;
    if (bucket !== "approved") repPlanStatus.set(p.id, bucket);
  }
  const dealerSeasonBucket = seasonalBucketByDealer(monthlyDealers, repPlanStatus, (pd) =>
    isCurrentlyOwnedBy(monthlyOwnerByDealer.get(pd.dealer.id), planById.get(pd.seasonPlanId)!.officerId));
  const seasonBucketOf = (dealerId: string): StatusBucket | null => approvedByDealer.has(dealerId) ? "approved" : dealerSeasonBucket.get(dealerId) ?? null;
  const mpBucket = new Map<string, { bucket: StatusBucket; status: string }>();
  const mpBaseline = new Set<string>();
  for (const mp of monthlyPlans) {
    const b = bucketOfStatus(mp.status);
    if (!b) continue;
    const key = `${mp.seasonPlanId}:${mp.seasonMonthId}`;
    if (selected.has(b)) mpBucket.set(key, { bucket: b, status: mp.status });
    if (baselineBuckets.has(b)) mpBaseline.add(key);
  }

  if (mpBucket.size > 0 || mpBaseline.size > 0) {
    for (const pd of monthlyDealers) {
      if (!pd.dealer.isActive || pd.dealer.status === "DEFAULTER") continue;
      const plan = planById.get(pd.seasonPlanId);
      if (!plan) continue;
      if (!isCurrentlyOwnedBy(monthlyOwnerByDealer.get(pd.dealer.id), plan.officerId)) continue;
      // Monthly plan quantities need BOTH: the month plan's own status in the bucket (below) and the dealer
      // selected by its seasonal status — the same dealer gate as sales, for the period and for the baseline.
      const dealerBucket = seasonBucketOf(pd.dealer.id);
      const dealerInBaseline = includesTerritorySale(dealerBucket, baselineBuckets, includeUnplanned);
      const dealerInPeriod = includesTerritorySale(dealerBucket, selected, includeUnplanned);
      if (!dealerInBaseline && !dealerInPeriod) continue;
      for (const l of pd.lines) {
        if (excludedProduct(l) || !l.monthlyEntries.some(entry => monthNameById.has(entry.seasonMonthId))) continue;
        const row = ensureRow(l);
        // Snapshot-first pricing (frozen on the line) with live-Master fallback.
        const rate = num(l.rateSnapshot ?? l.product.rate);
        const nbvPct = num(l.nbvPercentSnapshot ?? l.product.nbvPercent);
        for (const e of l.monthlyEntries) {
          const key = `${pd.seasonPlanId}:${e.seasonMonthId}`;
          if (!monthNameById.has(e.seasonMonthId)) continue;
          const inBaseline = dealerInBaseline && mpBaseline.has(key);
          const mp = dealerInPeriod ? mpBucket.get(key) : undefined;
          if (!inBaseline && !mp) continue; // this month is in neither the baseline nor a selected bucket
          const planInput = valueMonthly ? num(e.planValue ?? 0) : num(e.planQty);
          const fig = figuresForMode(monthlyMode, planInput, rate, nbvPct);
          // Planned (All Months) baseline — qty + amount — every baseline-gated month, always.
          if (inBaseline) {
            if (filter.collectCalendarActuals) { const dealer = dealerFinancials(pd.dealer, row); dealer.plannedAllMonths! += fig.totalQty ?? 0; dealer.plannedAllMonthsAmount! += fig.amount ?? 0; dealer.plannedAllMonthsNbv! += fig.nbv ?? 0; }
            row.plannedAllMonths += fig.totalQty ?? 0;
            row.plannedAllMonthsAmount += fig.amount ?? 0;
          }
          // Dealer Summary uses monthly plan amounts for the whole season or selected months.
          // Product Plan uses seasonal targets for Seasonal Total.
          if (!mp || (!isTotal && !selectedMonthSet.has(e.seasonMonthId))) continue;
          if (dealerView || filter.collectCalendarActuals) {
            const dealer = dealerFinancials(pd.dealer, row);
            dealer.planQty! += fig.totalQty ?? 0;
            dealer.planAmount += fig.amount ?? 0;
            dealer.planNbv += fig.nbv ?? 0;
            officersByBucket[mp.bucket].add(plan.officerId);
          }
          if (!isTotal) {
            addContribution(row, {
              bucket: mp.bucket, officerId: plan.officerId, officerName: officerName.get(plan.officerId) ?? plan.officerId,
              dealerId: pd.dealer.id, dealerName: pd.dealer.name, planId: plan.id, planType: "MONTHLY",
              version: plan.version, status: mp.status, monthId: e.seasonMonthId, monthName: monthNameById.get(e.seasonMonthId) ?? null,
              qty: fig.totalQty ?? 0, amount: fig.amount ?? 0, nbv: fig.nbv ?? 0,
            });
          }
        }
      }
    }
  }
  const unplannedOfficers = new Set<string>();
  const dealerBillScope: NonNullable<GroupProductPlan["dealerBillScope"]> = [];
  let dealerCredits: DealerCreditRecord[] | undefined;
  // Uploaded months carry no bills, so a dealer's bill list is complete only for Tally months.
  let dealerBillHistoryIncomplete = !tallySales;
  {
    type DealerPlan = (typeof monthlyDealers)[number];
    const dealerPlans = new Map<string, DealerPlan>();
    for (const pd of monthlyDealers) {
      const plan = planById.get(pd.seasonPlanId)!;
      if (!isCurrentlyOwnedBy(monthlyOwnerByDealer.get(pd.dealer.id), plan.officerId)) continue;
      const approved = approvedByDealer.get(pd.dealer.id);
      if (approved && approved.id !== pd.seasonPlanId) continue;
      const existing = dealerPlans.get(pd.dealer.id);
      if (!existing || compareSalesPlans(plan, planById.get(existing.seasonPlanId)!) < 0)
        dealerPlans.set(pd.dealer.id, pd);
    }

    const monthByKey = new Map<string, string>(season.months.flatMap((m) => m.calendarYear && m.calendarMonth
      ? [[`${m.calendarYear}-${String(m.calendarMonth).padStart(2, "0")}`, m.id] as const] : []));
    const snapshots = !tallySales ? [] : await prisma.tallySalesSnapshot.findMany({
      where: { monthKey: { in: [...monthByKey.keys()] }, actualDealerIds: { isEmpty: false } },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }],
      distinct: ["monthKey"],
      select: {
        id: true,
        monthKey: true,
        actualDealerIds: true,
        summary: true,
        jobId: true,
        observedAt: true,
        actuals: {
          where: {
            dealer: {
              deletedAt: null,
              OR: [
                { id: { in: [...dealerPlans.keys()] } },
                { assignments: { some: { officerId: { in: [...officerName.keys()] }, effectiveTo: null } } },
              ],
            },
          },
          select: {
            dealerId: true, productId: true, quantity: true, amount: true,
            dealer: { select: { id: true, name: true } },
            product: { select: { name: true, technicalName: true, rate: true, nbvPercent: true } },
          },
        },
      },
    });
    const coverageByMonth = new Map(snapshots.map((snapshot) =>
      [monthByKey.get(snapshot.monthKey)!, new Set(snapshot.actualDealerIds)]));
    const uploads = await prisma.salesUploadMonth.findMany({
      where: { monthKey: { in: [...monthByKey.keys()] } },
      select: {
        monthKey: true,
        complete: true,
        coveredDealerIds: true,
        actuals: {
          where: {
            dealer: {
              deletedAt: null,
              OR: [
                { id: { in: [...dealerPlans.keys()] } },
                { assignments: { some: { officerId: { in: [...officerName.keys()] }, effectiveTo: null } } },
              ],
            },
          },
          select: {
            dealerId: true, productId: true, quantity: true, amount: true,
            dealer: { select: { id: true, name: true } },
            product: { select: { name: true, technicalName: true, rate: true, nbvPercent: true } },
          },
        },
      },
    });
    const uploadByMonth = new Map(uploads.map((upload) => [monthByKey.get(upload.monthKey)!, upload]));
    const uploadCovered = (monthId: string, dealerId: string) => {
      const upload = uploadByMonth.get(monthId);
      return !!upload && (upload.complete || upload.coveredDealerIds.includes(dealerId));
    };
    const tallyCovered = (monthId: string, dealerId: string) => !!coverageByMonth.get(monthId)?.has(dealerId);
    const actualOwners = await getCurrentOwnerByDealer([
      ...snapshots.flatMap((snap) =>
        [...snap.actuals.map((actual) => actual.dealerId), ...(salesProductReview(snap.summary)?.pendingProducts.map(row => row.dealerId) ?? [])]),
      ...uploads.flatMap((upload) => upload.actuals.map((actual) => actual.dealerId)),
    ]);
    function addActual(
      dealer: { id: string; name: string },
      monthId: string,
      line: Parameters<typeof ensureRow>[0],
      qty: number,
      amount: number,
      nbvPercent: number,
      uploadedWithoutBills = false,
      review?: { notice?: string; nbvPending?: boolean; units: { unit: string; quantity: string }[] },
    ) {
      if (excludedProduct(line)) return;
      if (!qty && !amount) return;
      const pd = dealerPlans.get(dealer.id);
      const officerId = actualOwners.get(dealer.id) ?? monthlyOwnerByDealer.get(dealer.id)
        ?? (pd ? planById.get(pd.seasonPlanId)?.officerId : undefined);
      if (!officerId || !officerName.has(officerId)) return;
      // Seasonal status only: a dealer in an approved seasonal plan counts as Approved in EVERY month, whether or
      // not that month has an approved monthly plan.
      const bucket = seasonBucketOf(dealer.id);
      const inSeason = includesTerritorySale(bucket, baselineBuckets, includeUnplanned);
      const inPeriod = (isTotal || selectedMonthSet.has(monthId))
        && includesTerritorySale(bucket, selected, includeUnplanned);
      if (!inSeason && !inPeriod) return;
      const row = ensureRow(line);
      const nbv = review?.nbvPending ? 0 : calcNbv(amount, nbvPercent);
      const addUnits = (current: { unit: string; quantity: number }[] = []) => {
        const units = new Map(current.map(row => [row.unit, row.quantity]));
        for (const entry of review?.units ?? []) units.set(entry.unit, (units.get(entry.unit) ?? 0) + Number(entry.quantity));
        return [...units].map(([unit, quantity]) => ({ unit, quantity }));
      };
      if (filter.collectCalendarActuals) calendarActuals.push({
        monthKey: monthKeyById.get(monthId) ?? monthId,
        dealerId: dealer.id, productId: row.productId, qty, amount, nbv,
        season: inSeason, period: inPeriod, nbvPending: review?.nbvPending,
        units: (review?.units ?? []).map(unit => ({ unit: unit.unit, quantity: Number(unit.quantity) })),
      });
      const drawerBucket = includeUnplanned && bucket !== "approved" ? "unplanned" : bucket;
      const drawer = ensureDrawer(row.productId, drawerBucket ?? "unplanned", officerId, dealer.id, dealer.name);
      if (inSeason) {
        const financials = dealerFinancials(dealer, row);
        financials.seasonUnits = addUnits(financials.seasonUnits);
        financials.seasonSales! += qty;
        financials.seasonSalesAmount! += amount;
        row.seasonSalesUnits = addUnits(row.seasonSalesUnits);
        row.seasonSales += qty;
        row.seasonSalesAmount += amount;
        drawer.seasonSales.qty += qty;
        drawer.seasonSales.amount += amount;
        drawer.seasonSales.nbv += nbv;
      }
      if (inPeriod) {
        if (uploadedWithoutBills && dealer.id === billDealerId) dealerBillHistoryIncomplete = true;
        if (review?.nbvPending) row.nbvPending = true;
        if (review?.notice) row.reviewNotice = review.notice;
        row.periodSalesUnits = addUnits(row.periodSalesUnits);
        row.actual.qty += qty;
        row.actual.amount += amount;
        row.actual.nbv += nbv;
        drawer.periodSales.qty += qty;
        drawer.periodSales.amount += amount;
        drawer.periodSales.nbv += nbv;
        {
          const financials = dealerFinancials(dealer, row);
          if (review?.nbvPending) financials.nbvPending = true;
          if (review?.notice) financials.reviewNotice = review.notice;
          financials.actualUnits = addUnits(financials.actualUnits);
          financials.actualQty += qty;
          financials.actualAmount += amount;
          financials.actualNbv += nbv;
          if (dealerView && drawerBucket && drawerBucket !== "unplanned")
            officersByBucket[drawerBucket].add(officerId);
        }
        if (includeUnplanned && bucket !== "approved") unplannedOfficers.add(officerId);
      }
    }

    const pendingIds = [...new Set(snapshots.flatMap(snap => salesProductReview(snap.summary)?.pendingProducts.map(row => row.dealerId) ?? []))];
    const pendingDealers = new Map((pendingIds.length ? await prisma.dealer.findMany({
      where: { id: { in: pendingIds }, deletedAt: null },
      select: { id: true, name: true },
    }) : []).map(dealer => [dealer.id, dealer]));
    // Bill reads reuse the same ownership, month and seasonal-status policy as the
    // actuals below. This internal scope is only requested by the dealer bill API.
    const billPlan = billDealerId ? dealerPlans.get(billDealerId) : undefined;
    const billOwner = billDealerId ? (await getCurrentOwnerByDealer([billDealerId])).get(billDealerId)
      ?? monthlyOwnerByDealer.get(billDealerId)
      ?? (billPlan ? planById.get(billPlan.seasonPlanId)?.officerId : undefined) : undefined;
    for (const snapshot of snapshots) {
      const monthId = monthByKey.get(snapshot.monthKey)!;
      if (billDealerId && billOwner && officerName.has(billOwner) && snapshot.actualDealerIds.includes(billDealerId)) {
        if ((isTotal || selectedMonthSet.has(monthId)) && includesTerritorySale(seasonBucketOf(billDealerId), selected, includeUnplanned))
          dealerBillScope.push({ snapshotId: snapshot.id, monthKey: snapshot.monthKey });
      }
      const review = salesProductReview(snapshot.summary);
      for (const pending of review?.pendingProducts ?? []) {
        const dealer = pendingDealers.get(pending.dealerId);
        if (!dealer || !snapshot.actualDealerIds.includes(dealer.id)) continue;
        addActual(dealer, monthId, {
          productId: pending.productId,
          product: { name: pending.name, technicalName: null, rate: 0, nbvPercent: 0 },
        }, Number(pending.quantity), Number(pending.amount), 0, false,
          { notice: pending.notice, nbvPending: true, units: pending.units });
      }
      const unitsByProduct = new Map(review?.productUnits.map(row => [`${row.dealerId}:${row.productId}`, row.units]) ?? []);
      for (const actual of snapshot.actuals) {
        const pd = dealerPlans.get(actual.dealerId);
        const survivor = eff.effId(actual.productId);
        const line = pd?.lines.find((line) => line.productId === survivor);
        addActual(actual.dealer, monthId, actual, num(actual.quantity), num(actual.amount),
          num(line?.nbvPercentSnapshot ?? eff.meta(survivor)?.nbvPercent ?? actual.product.nbvPercent), false,
          { units: unitsByProduct.get(`${actual.dealerId}:${actual.productId}`) ?? [] });
      }
    }
    // Uploaded Sales Register months, for dealer-months without a verified Tally Sales month.
    for (const upload of uploads) {
      const monthId = monthByKey.get(upload.monthKey)!;
      for (const actual of upload.actuals) {
        if (!uploadCovered(monthId, actual.dealerId) || tallyCovered(monthId, actual.dealerId)) continue;
        const pd = dealerPlans.get(actual.dealerId);
        const survivor = eff.effId(actual.productId);
        const line = pd?.lines.find((line) => line.productId === survivor);
        addActual(actual.dealer, monthId, actual, num(actual.quantity), num(actual.amount),
          num(line?.nbvPercentSnapshot ?? eff.meta(survivor)?.nbvPercent ?? actual.product.nbvPercent), true);
      }
    }
    // Older plan-line actuals for dealer/months covered by neither a Tally month nor an uploaded month.
    for (const pd of dealerPlans.values()) {
      for (const line of pd.lines) {
        for (const entry of line.monthlyEntries) {
          if (!monthNameById.has(entry.seasonMonthId) || tallyCovered(entry.seasonMonthId, pd.dealer.id)
            || uploadCovered(entry.seasonMonthId, pd.dealer.id))
            continue;
          addActual(pd.dealer, entry.seasonMonthId, line, num(entry.saleQty), num(entry.saleValue ?? 0),
            num(line.nbvPercentSnapshot ?? line.product.nbvPercent), true);
        }
      }
    }

    if (tallySales) {
      // Dealer-level financial notes have no stock lines and therefore cannot be
      // deducted again through product actuals. Read them once for this report,
      // using the same exact names, current owner and seasonal-status policy.
      const [allDealers, aliases] = await Promise.all([
        prisma.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
        prisma.dealerAlias.findMany({ select: { tallyName: true, systemDealerId: true } }),
      ]);
      const names = new Map(salesPartyNames(allDealers, aliases, true)
        .filter((entry) => entry.dealerIds.length === 1)
        .map((entry) => [entry.name, entry.dealerIds[0]]));
      const dealersById = new Map(allDealers.map((dealer) => [dealer.id, dealer]));
      const owners = await getCurrentOwnerByDealer(allDealers.map((dealer) => dealer.id));
      const records = new Map<string, DealerCreditRecord>();
      const recordFor = (dealerId: string) => {
        let record = records.get(dealerId);
        if (!record) {
          record = { dealerId, name: dealersById.get(dealerId)?.name ?? "Dealer", notes: [], unavailable: false };
          records.set(dealerId, record);
        }
        return record;
      };
      const ownership = (dealerId: string) => owners.get(dealerId) ?? monthlyOwnerByDealer.get(dealerId)
        ?? (dealerPlans.has(dealerId) ? planById.get(dealerPlans.get(dealerId)!.seasonPlanId)?.officerId : undefined);
      const included = (dealerId: string, monthId: string) => {
        const owner = ownership(dealerId);
        return !!owner && officerName.has(owner) && (isTotal || selectedMonthSet.has(monthId))
          && includesTerritorySale(seasonBucketOf(dealerId), selected, includeUnplanned);
      };
      const scopedSnapshots = snapshots.filter((snapshot) => isTotal || selectedMonthSet.has(monthByKey.get(snapshot.monthKey)!));
      const snapshotById = new Map(scopedSnapshots.map((snapshot) => [snapshot.id, snapshot]));
      const sourceParties = scopedSnapshots.length ? await prisma.tallySalesVoucher.groupBy({
        by: ["snapshotId", "partyName"],
        where: { snapshotId: { in: scopedSnapshots.map((snapshot) => snapshot.id) }, cancelled: false, optional: false },
      }) : [];
      const attributedSources = new Set(sourceParties.flatMap((party) => {
        const dealerId = names.get(party.partyName);
        return dealerId ? [party.snapshotId + ":" + dealerId] : [];
      }));
      for (const snapshot of scopedSnapshots) {
        const summary = snapshot.summary as { held?: { dealerId: string }[] } | null;
        const held = Array.isArray(summary?.held) ? summary.held : [];
        const monthId = monthByKey.get(snapshot.monthKey)!;
        if (!Array.isArray(summary?.held))
          for (const dealerId of snapshot.actualDealerIds)
            if (included(dealerId, monthId)) recordFor(dealerId).unavailable = true;
        for (const row of held)
          if (typeof row?.dealerId === "string" && included(row.dealerId, monthId)) recordFor(row.dealerId).unavailable = true;
        for (const actual of snapshot.actuals)
          if (!excludedProduct(actual) && (num(actual.quantity) || num(actual.amount)) && included(actual.dealerId, monthId)
            && !attributedSources.has(snapshot.id + ":" + actual.dealerId)) recordFor(actual.dealerId).unavailable = true;
      }
      const notes = scopedSnapshots.length ? await prisma.tallySalesVoucher.findMany({
        where: {
          snapshotId: { in: scopedSnapshots.map((snapshot) => snapshot.id) },
          family: "Credit Note",
        },
        select: { id: true, guid: true, snapshotId: true, partyName: true, billDate: true, billNumber: true, typeName: true, ledgerEntries: true, cancelled: true, optional: true, _count: { select: { items: true } } },
        orderBy: [{ billDate: "desc" }, { billNumber: "asc" }, { id: "asc" }],
      }) : [];
      // A repeated GUID in selected monthly captures uses the most recently read
      // source, rather than deducting the same credit twice in a season/range.
      const rank = new Map(scopedSnapshots.map((snapshot, index) => [snapshot.id, index]));
      notes.sort((a, b) => rank.get(a.snapshotId)! - rank.get(b.snapshotId)!);
      const seen = new Set<string>();
      for (const note of notes) {
        const identity = note.guid.toLowerCase();
        if (seen.has(identity)) continue;
        seen.add(identity);
        const sourceSnapshot = snapshotById.get(note.snapshotId)!;
        const calendarCredit = { guid: note.guid, observedAt: sourceSnapshot.observedAt.toISOString(), snapshotId: sourceSnapshot.id, noteId: null as string | null };
        if (filter.collectCalendarActuals) calendarCredits.push(calendarCredit);
        if (note.cancelled || note.optional || note._count.items > 0) continue;
        const dealerId = names.get(note.partyName);
        const snapshot = snapshotById.get(note.snapshotId)!;
        const monthId = monthByKey.get(snapshot.monthKey)!;
        if (!dealerId || !included(dealerId, monthId)) continue;
        const record = recordFor(dealerId);
        if (!snapshot.actualDealerIds.includes(dealerId)) record.unavailable = true;
        const amounts = recordedLedgerAmounts(note.partyName, note.ledgerEntries);
        calendarCredit.noteId = note.id;
        record.notes.push({
          id: note.id, guid: note.guid, monthKey: snapshot.monthKey, date: note.billDate,
          number: note.billNumber, type: note.typeName,
          amount: amounts.excludingGst === null ? null : Number(amounts.excludingGst),
          grossAmount: amounts.total === null ? null : Number(amounts.total),
          taxes: amounts.taxes,
        });
        const owner = ownership(dealerId)!;
        const bucket = seasonBucketOf(dealerId);
        if (dealerView && bucket) officersByBucket[bucket].add(owner);
        if (includeUnplanned && bucket !== "approved") unplannedOfficers.add(owner);
      }
      // Publication replaces a snapshot atomically. If it changed between the
      // product read and note read, don't combine two versions into a net figure.
      const versions = scopedSnapshots.length ? await prisma.tallySalesSnapshot.findMany({
        where: { id: { in: scopedSnapshots.map((snapshot) => snapshot.id) } },
        select: { id: true, jobId: true },
      }) : [];
      const currentVersions = new Map(versions.map((snapshot) => [snapshot.id, snapshot.jobId]));
      for (const snapshot of scopedSnapshots)
        if (currentVersions.get(snapshot.id) !== snapshot.jobId)
          for (const dealerId of snapshot.actualDealerIds)
            if (included(dealerId, monthByKey.get(snapshot.monthKey)!)) recordFor(dealerId).unavailable = true;
      const visibleDealerIds = new Set([...dealerProducts.values()].map((row) => row.dealerId));
      for (const record of records.values()) if (record.notes.length) visibleDealerIds.add(record.dealerId);
      for (const dealerId of visibleDealerIds) {
        const record = recordFor(dealerId);
        for (const monthId of monthByKey.values())
          if (included(dealerId, monthId) && !coverageByMonth.get(monthId)?.has(dealerId)
            && (!filter.collectCalendarActuals || (monthKeyById.get(monthId) ?? "") <= currentMonthKey)) record.unavailable = true;
      }
      dealerCredits = [...records.values()].filter((record) => visibleDealerIds.has(record.dealerId));
    }
  }

  // Quantities in different units have no single scalar total. The original unit
  // balances stay available for display; amounts and known NBV remain complete.
  for (const row of productRows.values()) {
    if ((row.seasonSalesUnits?.length ?? 0) > 1) row.seasonSales = 0;
    if ((row.periodSalesUnits?.length ?? 0) > 1) row.actual.qty = 0;
  }
  for (const row of dealerProducts.values())
    if ((row.actualUnits?.length ?? 0) > 1) row.actualQty = 0;

  // Derived Territory Plan comparison columns. Source aggregates above remain unchanged; only the
  // signed Territory Plan direction is applied here (operational monthly/sales position minus season baseline).
  for (const row of productRows.values()) {
    const metrics = deriveTerritoryPlanMetrics(row);
    row.remaining = metrics.remaining;
    row.pendingSales = metrics.pendingSales;
    row.remainingAmount = metrics.remainingAmount;
    row.pendingAmount = metrics.pendingAmount;
  }

  // Officer breakdown — derived from the SAME contributions (no separate logic).
  if (!dealerView) {
    for (const c of contributions) officersByBucket[c.bucket].add(c.officerId);
  }
  const includedOfficerIds = new Set<string>([...officersByBucket.approved, ...officersByBucket.submitted, ...officersByBucket.draft, ...unplannedOfficers]);
  const refs = (ids: Set<string>): OfficerRef[] => [...ids].map((id) => ({ id, name: officerName.get(id) ?? id })).sort((a, b) => a.name.localeCompare(b.name));
  // Per-product officer counts per bucket.
  for (const row of productRows.values()) {
    const per: Record<StatusBucket, Set<string>> = { approved: new Set(), submitted: new Set(), draft: new Set() };
    for (const c of row.contributions) per[c.bucket].add(c.officerId);
    for (const b of ALL_BUCKETS) row.byBucket[b].officerCount = per[b].size;
    row.drawer = [...(drawerByProduct.get(row.productId)?.values() ?? [])];
  }

  const officerBreakdown: GroupOfficerBreakdown = {
    total: officers.length,
    includedCount: includedOfficerIds.size,
    byBucket: { approved: refs(officersByBucket.approved), submitted: refs(officersByBucket.submitted), draft: refs(officersByBucket.draft) },
    ...(includeUnplanned ? { withUnplannedSales: refs(unplannedOfficers) } : {}),
    excluded: officers.filter((o) => !includedOfficerIds.has(o.id)).map((o) => ({ name: o.name, reason: "No plan or sales for this selection" })),
  };

  if (dealerView) {
    const rows = [...dealerProducts.values()];
    const names = await loadDealerAliasNameMap([...new Set([...rows.map((dealer) => dealer.dealerId), ...(dealerCredits ?? []).map((dealer) => dealer.dealerId)])]);
    for (const row of rows) row.name = names.get(row.dealerId) ?? row.name;
    for (const record of dealerCredits ?? []) record.name = names.get(record.dealerId) ?? record.name;
    return { ...base, officers: officerBreakdown, products: [], dealerProducts: rows, ...(filter.collectCalendarActuals ? { calendarActuals, calendarCredits } : {}), ...(dealerCredits ? { dealerCredits } : {}), ...(billDealerId ? { dealerBillScope, dealerBillHistoryIncomplete } : {}) };
  }

  // Annotate clearance (group-specific, by groupId + productId) — display-only.
  const clearance = await clearanceMapForGroup(groupId);
  for (const row of productRows.values()) {
    const c = clearance.get(row.productId);
    if (c) { row.isClearance = true; row.clearanceQty = c.clearanceQty; }
  }

  // DISPLAY-only: alias-preferred dealer names in the Product Detail drawer + contributions (Territory Plan
  // → click a product → dealer rows). The dealer id is untouched — only the shown label changes.
  const drawerDealerIds = new Set<string>();
  for (const row of productRows.values()) {
    for (const d of row.drawer) drawerDealerIds.add(d.dealerId);
    for (const c of row.contributions) drawerDealerIds.add(c.dealerId);
  }
  for (const record of dealerCredits ?? []) drawerDealerIds.add(record.dealerId);
  const drawerAliasNames = await loadDealerAliasNameMap([...drawerDealerIds]);
  if (drawerAliasNames.size > 0) {
    for (const row of productRows.values()) {
      for (const d of row.drawer) { const a = drawerAliasNames.get(d.dealerId); if (a) d.dealerName = a; }
      for (const c of row.contributions) { const a = drawerAliasNames.get(c.dealerId); if (a) c.dealerName = a; }
    }
    for (const record of dealerCredits ?? []) record.name = drawerAliasNames.get(record.dealerId) ?? record.name;
    for (const row of dealerProducts.values()) row.name = drawerAliasNames.get(row.dealerId) ?? row.name;
  }

  // Season-stable ordering so products don't disappear/reorder when only the period selection changes.
  const products = [...productRows.values()].sort((a, b) => b.seasonQty - a.seasonQty || b.total.amount - a.total.amount);
  return { ...base, officers: officerBreakdown, products, ...(filter.collectCalendarActuals ? { calendarActuals, calendarCredits } : {}),
    ...(filter.collectCalendarActuals ? { dealerProducts: [...dealerProducts.values()] } : {}),
    ...(dealerCredits ? { dealerCredits } : {}),
    // Dealer-product rows behind every product: the Category / Plan View sidebars list who sold each one.
    creditDealerProducts: [...dealerProducts.values()] };
}
