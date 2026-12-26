import "server-only";
import { prisma } from "@/lib/prisma";
import { isTestingApp } from "@/features/testing/environment";
import { currentFirst } from "@/features/testing/periods";
import { territoryScope } from "./territory-access";
import { OPEN_PLANNING_PERIOD } from "@/lib/open-planning-period";
import { ApiError, type AuthContext } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getGroupProductPlan, type GroupPlanFilter, type GroupProductPlan } from "./group-plan.server";
import { createGroupPlanSource } from "./group-plan-source.server";
import { calendarReportRange, configuredSeasonMonths, financialYearMonths, monthKey, selectedReportMonths, type ReportMonth } from "./group-report-period";
import { mergeGroupReports } from "./group-report-merge";
import type { DealerCreditRecord } from "./dealer-credit-adjustments";
import { computePlanSplits } from "./product-plan-views";
import { dealerCreditTotals } from "./product-plan-detail";

const seasonStart = (source: { year: number; startYear?: number | null; startMonth?: number | null }) =>
  (source.startYear ?? source.year) * 12 + (source.startMonth ?? 1);

export async function groupReportOptions(ctx: AuthContext, groupId: string, { includeClosedMonths = false } = {}) {
  territoryScope(ctx, groupId);
  const [states, rawSeasons] = await Promise.all([
    prisma.userGroup.findMany({ where: isAdministrativeRole(ctx.role) ? {} : { id: ctx.groupId! }, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    // The Recovery report can read closed months inside a selectable season.
    prisma.season.findMany({ where: OPEN_PLANNING_PERIOD.season, orderBy: [{ year: "desc" }, { createdAt: "asc" }], select: {
      id: true, name: true, year: true, status: true, startMonth: true, startYear: true, endMonth: true, endYear: true,
      months: { where: includeClosedMonths ? undefined : { status: "OPEN" }, orderBy: [{ calendarYear: "asc" }, { calendarMonth: "asc" }], select: { id: true, name: true, order: true, calendarYear: true, calendarMonth: true, status: true } },
    } }),
  ]);
  // Canonical display spelling/OPEN record wins over case-duplicate legacy seasons.
  const seasons = rawSeasons.filter(season => !rawSeasons.some(other => other.id !== season.id && other.year === season.year && other.name.toLowerCase() === season.name.toLowerCase()
    && (other.status === "OPEN" && season.status !== "OPEN" || other.status === season.status && other.name === other.name[0].toUpperCase() + other.name.slice(1).toLowerCase() && other.name !== season.name)))
    .map(season => ({ ...season, months: configuredSeasonMonths(season).map((m, index) => ({ ...m, order: index + 1 })) }));
  if (!states.some(state => state.id === groupId)) throw new ApiError(404, "Group not found");
  return { states, seasons: isTestingApp() ? currentFirst(seasons) : seasons };
}

export async function getGroupReport(ctx: AuthContext, groupId: string, seasonId: string, filter: GroupPlanFilter, dealerId?: string): Promise<GroupProductPlan> {
  const options = await groupReportOptions(ctx, groupId);
  // A Sales Officer's report (including the cross-season planning lookup below) covers only their own plans.
  const scoped = territoryScope(ctx, groupId);
  if (scoped.officerId) filter = { ...filter, officerId: scoped.officerId };
  const stateIds = [...new Set(filter.stateIds?.length ? filter.stateIds : [groupId])];
  if (stateIds.length > 30 || stateIds.some(id => !options.states.some(state => state.id === id))) throw new ApiError(403, "One or more selected states are outside your access");
  if (filter.financialYear !== undefined && (!Number.isInteger(filter.financialYear) || filter.financialYear < 2000 || filter.financialYear > 2099)) throw new ApiError(422, "Choose a valid financial year");
  const summary = filter.dealerSummary && !filter.dealerPlan && !dealerId;
  // Dealer targets and all-month plans follow the same selected status buckets as its period.
  if (summary) filter = {...filter, seasonMetrics:"filters"};
  // The lighter Product View detail levels apply to the Product View only; every other view gets the full report.
  const productDetail = !summary && !filter.dealerPlan && filter.groupBy !== "dealer" && filter.productView !== "plan" && !dealerId ? filter.detail : undefined;
  if (productDetail === "dealers" && !filter.productId) throw new ApiError(422, "productId is required");
  filter = { ...filter, detail: productDetail, productId: productDetail === "dealers" ? filter.productId : undefined };
  const requestedMonth = filter.view === "month" ? filter.fromMonthId : undefined;
  // One calendar month can sit in more than one configured season (for example Kharif ending in November
  // while Rabi starts in October). Month Summary reads every such season, newest start first.
  const monthSeasons = summary && requestedMonth
    ? options.seasons.filter(source=>source.months.some(month=>monthKey(month)===requestedMonth || month.id===requestedMonth))
      .sort((a,b)=>seasonStart(b)-seasonStart(a))
    : [];
  const monthSeason = monthSeasons[0];
  const season = monthSeason ?? options.seasons.find(s => s.id === seasonId);
  if (!season) throw new ApiError(422, "Choose a season from Seasons");
  let customRange: ReturnType<typeof calendarReportRange> | undefined;
  if (filter.calendarFrom !== undefined || filter.calendarTo !== undefined) {
    try { customRange = calendarReportRange(filter.calendarFrom ?? "", filter.calendarTo ?? ""); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Choose valid From and To months"); }
  }
  const annual = !monthSeason && (filter.financialYear !== undefined || !!customRange);
  const months = customRange?.months ?? (annual ? financialYearMonths(filter.financialYear!) : season.months);
  const chosen = monthSeason ? months.filter(month=>month.id===requestedMonth || monthKey(month)===requestedMonth)
    : customRange?.selected ?? selectedReportMonths(months, filter);
  const selected = new Set(chosen.map(month => annual ? month.id : monthKey(month)));
  const available = new Set(months.map(month => month.id));
  const sharedMonth = monthSeasons.length > 1;
  const planningScopes = annual || sharedMonth ? await prisma.seasonPlan.findMany({
    where: { season: OPEN_PLANNING_PERIOD.season, lifecycleState: "ACTIVE", planningType: "SEASONAL", officer: { groupId: { in: stateIds }, isActive: true, ...(filter.officerId ? { id: filter.officerId } : {}) } },
    select: { seasonId: true, officer: { select: { groupId: true } } },
    distinct: ["seasonId", "officerId"],
  }) : [];
  const tasks: { stateId: string; source: typeof season; months: ReportMonth[]; noTargets: boolean }[] = [];
  for (const stateId of stateIds) {
    const plannedSeasons = new Set(planningScopes.filter(scope => scope.officer.groupId === stateId).map(scope => scope.seasonId));
    const scopes: Omit<(typeof tasks)[number], "stateId">[] = annual ? options.seasons.filter(source => plannedSeasons.has(source.id)).map(source => ({ source,
      months: source.months.filter(month => available.has(monthKey(month) ?? "")), noTargets: false,
    })).filter(scope => scope.months.length) : sharedMonth ? monthSeasons.filter(source => plannedSeasons.has(source.id))
      .map(source => ({ source, months: source.months, noTargets: false })) : [{ source: season, months: season.months, noTargets: false }];
    // A state without a seasonal plan in any of them still reports its actuals through the newest season.
    if (sharedMonth && !scopes.length) scopes.push({ source: season, months: season.months, noTargets: false });
    if (annual) {
      const covered = new Set(scopes.flatMap(scope => scope.months.map(month => monthKey(month))));
      const gaps = months.filter(month => !covered.has(month.id));
      if (gaps.length) scopes.push({ source: season, months: gaps, noTargets: true });
    }
    scopes.sort((a,b) => seasonStart(b.source) - seasonStart(a.source));
    tasks.push(...scopes.map(scope => ({ stateId, ...scope })));
  }
  // Every state/season part shares ONE source, so each read is made once for all parts together (one query
  // over their combined ids) instead of once per part. Each part still keeps only its own rows.
  const source = createGroupPlanSource();
  const reports = await Promise.all(tasks.map(scope => {
    const ids = scope.months.filter(month => selected.has(monthKey(month))).map(month => month.id);
    return getGroupProductPlan(ctx, scope.stateId, scope.source.id, {
      ...filter, stateIds: undefined, financialYear: undefined, calendarFrom: undefined, calendarTo: undefined, fromMonthId: undefined, toMonthId: undefined,
      view: annual || filter.view !== "total" ? "range" : "total", monthIds: ids,
      calendarMonths: scope.months, noSeasonTargets: scope.noTargets, collectCalendarActuals: true,
    }, dealerId, source);
  }));
  const result = mergeGroupReports(reports);
  result.groupName = options.states.filter(state => stateIds.includes(state.id)).map(state => state.name).join(", ");
  result.seasonName = customRange ? "Calendar period" : annual ? `FY ${filter.financialYear}–${String(filter.financialYear! + 1).slice(-2)}` : `${season.name} ${season.year}`;
  result.months = months;
  result.filter = { ...filter, buckets: reports[0].filter.buckets, monthIds: chosen.map(month => month.id), includeUnplanned: reports.some(r => r.filter.includeUnplanned) };
  // Plan View: split before dealer rows lose their period quantities and products lose their contributions.
  const planView = filter.productView === "plan" && !summary && !filter.dealerPlan && filter.groupBy !== "dealer" && !dealerId;
  if (planView) {
    const splits = computePlanSplits(result.products, result.dealerProducts ?? []);
    for (const row of result.products) row.planSplit = splits.get(row.productId);
    const dealerRows = new Map((result.dealerProducts ?? []).map(row => [`${row.dealerId}:${row.productId}`, row]));
    for (const product of result.products) {
      for (const contribution of product.contributions) {
        if (!contribution.qty && !contribution.amount && !contribution.nbv) continue;
        const row = dealerRows.get(`${contribution.dealerId}:${product.productId}`);
        if (!row) continue;
        const plan = row.productPeriodPlan ??= { qty: 0, amount: 0, nbv: 0 };
        plan.qty += contribution.qty;
        plan.amount += contribution.amount;
        plan.nbv += contribution.nbv;
      }
    }
  }
  if (summary) {
    result.dealerSummaryLayout = filter.view === "month" ? "month" : !annual && filter.view === "total" ? "season" : "range";
    result.openingBalanceAvailable = result.dealerSummaryLayout !== "month" || !!monthSeason;
    if (result.dealerSummaryLayout === "month" && monthSeason) {
      const first = chosen[0];
      const target = first ? monthKey(first) ?? first.id : undefined;
      // Each season's opening covers its own earlier months. A dealer uses the opening of every season that
      // holds its plan; a dealer without a plan in any of them uses the newest season only, so overlapping
      // earlier months are never subtracted twice for an unplanned dealer.
      const sources = [...new Map(tasks.filter(task => !task.noTargets).map(task => [task.source.id, task.source])).values()];
      const plannedIn = new Map<string, Set<string>>();
      reports.forEach((report, index) => {
        for (const row of report.dealerProducts ?? []) {
          if (!row.approvedSeasonProduct && !row.seasonAmount && !row.plannedAllMonthsAmount && !row.planAmount) continue;
          const seasons = plannedIn.get(row.dealerId) ?? new Set<string>();
          seasons.add(tasks[index].source.id);
          plannedIn.set(row.dealerId, seasons);
        }
      });
      const applies = (dealerId: string, sourceId: string) => {
        const planned = plannedIn.get(dealerId);
        return planned?.size ? planned.has(sourceId) : sourceId === sources[0]?.id;
      };
      const existing = new Map((result.dealerProducts ?? []).map(row=>[`${row.dealerId}:${row.productId}`,row]));
      const opened = new Set<string>();
      const credits = new Map<string, DealerCreditRecord>();
      for (const source of sources) {
        const previous = source.months.filter(month=>target && (monthKey(month) ?? month.id) < target);
        if (!previous.length) continue;
        const opening = await getGroupReport(ctx,groupId,source.id,{
          ...filter, dealerSummary:false,financialYear:undefined,calendarFrom:undefined,calendarTo:undefined,
          view:"range",fromMonthId:previous[0].id,toMonthId:previous[previous.length-1].id,monthIds:[],groupBy:"dealer",
        });
        for (const row of opening.dealerProducts ?? []) {
          if (!applies(row.dealerId, source.id)) continue;
          const key = `${row.dealerId}:${row.productId}`;
          let current = existing.get(key);
          if (!current) { current = {...row,planAmount:0,planNbv:0,actualQty:0,actualAmount:0,actualNbv:0,nbvPending:false};existing.set(key,current); }
          if (!opened.has(key)) { current.openingActualAmount=0;current.openingActualNbv=0;current.openingNbvPending=false;opened.add(key); }
          current.openingActualAmount=(current.openingActualAmount ?? 0)+row.actualAmount;
          current.openingActualNbv=(current.openingActualNbv ?? 0)+row.actualNbv;
          current.openingNbvPending=!!current.openingNbvPending || !!row.nbvPending;
        }
        for (const record of opening.dealerCredits ?? []) {
          if (!applies(record.dealerId, source.id)) continue;
          const saved = credits.get(record.dealerId);
          if (!saved) { credits.set(record.dealerId, structuredClone(record)); continue; }
          saved.notes = [...new Map([...saved.notes, ...record.notes].map(note => [note.guid.toLowerCase(), note])).values()];
          saved.unavailable ||= record.unavailable;
        }
      }
      result.dealerProducts=[...existing.values()];
      result.openingDealerCredits=[...credits.values()];
    }
  }
  // Only the chosen dealer needs the full monthly-style product matrix.
  if (filter.dealerPlan) {
    result.dealerOptions = [...new Map((result.dealerProducts ?? []).map(row => [row.dealerId, { id: row.dealerId, name: row.name }])).values()];
    result.dealerProducts = (result.dealerProducts ?? []).filter(row => row.dealerId === filter.planDealerId);
    delete result.creditDealerProducts;
  } else {
    const rows = result.dealerProducts ?? [];
    for (const row of rows) {
      if (!summary) {
        delete row.seasonNbv; delete row.plannedAllMonthsNbv;
        // Product Plan uses the dealer-level baseline alongside the selected period's actuals.
        if (filter.groupBy === "dealer" || dealerId) {
          delete row.seasonQty; delete row.seasonAmount; delete row.plannedAllMonths; delete row.plannedAllMonthsAmount;
        }
      }
      if (!planView) { delete row.seasonSales; delete row.seasonSalesAmount; delete row.seasonUnits; }
      delete row.planQty;
    }
    if (filter.groupBy === "dealer") delete result.creditDealerProducts;
    else {
      // Summary: per-dealer totals for the credit summary. Dealers: only the opened product's rows.
      result.creditDealerProducts = productDetail === "summary" ? dealerCreditTotals(rows)
        : productDetail === "dealers" ? rows.filter(row => row.productId === filter.productId) : rows;
      delete result.dealerProducts;
    }
  }
  for (const row of result.products) {
    delete row.officerIds;
    row.contributions = [];
    // Category and Plan drill-downs use these records only to resolve a dealer's sales officers.
    row.drawer = row.drawer.filter(entry => [entry.seasonPlan,entry.seasonSales,entry.periodSales].some(value => value.qty || value.amount || value.nbv));
  }
  return result;
}
