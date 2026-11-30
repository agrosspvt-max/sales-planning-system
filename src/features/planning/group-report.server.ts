import "server-only";
import { Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getGroupProductPlan, type GroupPlanFilter, type GroupProductPlan } from "./group-plan.server";
import { calendarReportRange, configuredSeasonMonths, financialYearMonths, monthKey, selectedReportMonths } from "./group-report-period";
import { mergeGroupReports } from "./group-report-merge";

export async function groupReportOptions(ctx: AuthContext, groupId: string) {
  if (!isAdministrativeRole(ctx.role) && ctx.role !== Role.REGIONAL_MANAGER) throw new ApiError(403, "Only an admin or manager can view group planning");
  if (ctx.role === Role.REGIONAL_MANAGER && ctx.groupId !== groupId) throw new ApiError(403, "You can only view your own group's planning");
  const [states, rawSeasons] = await Promise.all([
    prisma.userGroup.findMany({ where: ctx.role === Role.REGIONAL_MANAGER ? { id: ctx.groupId! } : {}, orderBy: { name: "asc" }, select: { id: true, name: true } }),
    prisma.season.findMany({ orderBy: [{ year: "desc" }, { createdAt: "asc" }], select: {
      id: true, name: true, year: true, status: true, startMonth: true, startYear: true, endMonth: true, endYear: true,
      months: { orderBy: [{ calendarYear: "asc" }, { calendarMonth: "asc" }], select: { id: true, name: true, order: true, calendarYear: true, calendarMonth: true } },
    } }),
  ]);
  // Canonical display spelling/OPEN record wins over case-duplicate legacy seasons.
  const seasons = rawSeasons.filter(season => !rawSeasons.some(other => other.id !== season.id && other.year === season.year && other.name.toLowerCase() === season.name.toLowerCase()
    && (other.status === "OPEN" && season.status !== "OPEN" || other.status === season.status && other.name === other.name[0].toUpperCase() + other.name.slice(1).toLowerCase() && other.name !== season.name)))
    .map(season => ({ ...season, months: configuredSeasonMonths(season).map((m, index) => ({ ...m, order: index + 1 })) }));
  if (!states.some(state => state.id === groupId)) throw new ApiError(404, "Group not found");
  return { states, seasons };
}

export async function getGroupReport(ctx: AuthContext, groupId: string, seasonId: string, filter: GroupPlanFilter, dealerId?: string): Promise<GroupProductPlan> {
  const options = await groupReportOptions(ctx, groupId);
  const stateIds = [...new Set(filter.stateIds?.length ? filter.stateIds : [groupId])];
  if (stateIds.length > 30 || stateIds.some(id => !options.states.some(state => state.id === id))) throw new ApiError(403, "One or more selected states are outside your access");
  if (filter.financialYear !== undefined && (!Number.isInteger(filter.financialYear) || filter.financialYear < 2000 || filter.financialYear > 2099)) throw new ApiError(422, "Choose a valid financial year");
  const summary = filter.dealerSummary && !filter.dealerPlan && !dealerId;
  // Dealer targets and all-month plans follow the same selected status buckets as its period.
  if (summary) filter = {...filter, seasonMetrics:"filters"};
  const requestedMonth = filter.view === "month" ? filter.fromMonthId : undefined;
  const monthSeason = summary && requestedMonth ? options.seasons.find(source=>source.months.some(month=>monthKey(month)===requestedMonth || month.id===requestedMonth)) : undefined;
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
  const planningScopes = annual ? await prisma.seasonPlan.findMany({
    where: { lifecycleState: "ACTIVE", planningType: "SEASONAL", officer: { groupId: { in: stateIds }, isActive: true, ...(filter.officerId ? { id: filter.officerId } : {}) } },
    select: { seasonId: true, officer: { select: { groupId: true } } },
    distinct: ["seasonId", "officerId"],
  }) : [];
  const tasks: { stateId: string; source: typeof season; months: typeof months; noTargets: boolean }[] = [];
  for (const stateId of stateIds) {
    const plannedSeasons = new Set(planningScopes.filter(scope => scope.officer.groupId === stateId).map(scope => scope.seasonId));
    const scopes = annual ? options.seasons.filter(source => plannedSeasons.has(source.id)).map(source => ({ source,
      months: source.months.filter(month => available.has(monthKey(month) ?? "")), noTargets: false,
    })).filter(scope => scope.months.length) : [{ source: season, months: season.months, noTargets: false }];
    if (annual) {
      const covered = new Set(scopes.flatMap(scope => scope.months.map(month => monthKey(month))));
      const gaps = months.filter(month => !covered.has(month.id));
      if (gaps.length) scopes.push({ source: season, months: gaps, noTargets: true });
    }
    scopes.sort((a,b) => (b.source.startYear ?? b.source.year) * 12 + (b.source.startMonth ?? 1) - ((a.source.startYear ?? a.source.year) * 12 + (a.source.startMonth ?? 1)));
    tasks.push(...scopes.map(scope => ({ stateId, ...scope })));
  }
  const reports = [];
  // Two independent scopes at a time bound load while keeping larger annual reports responsive.
  for (let offset = 0; offset < tasks.length; offset += 2) {
    const batch = await Promise.allSettled(tasks.slice(offset,offset+2).map(async scope => {
      const ids = scope.months.filter(month => selected.has(monthKey(month))).map(month => month.id);
      return getGroupProductPlan(ctx, scope.stateId, scope.source.id, {
        ...filter, stateIds: undefined, financialYear: undefined, calendarFrom: undefined, calendarTo: undefined, fromMonthId: undefined, toMonthId: undefined,
        view: annual || filter.view !== "total" ? "range" : "total", monthIds: ids,
        calendarMonths: scope.months, noSeasonTargets: scope.noTargets, collectCalendarActuals: true,
      }, dealerId);
    }));
    for (const result of batch) {
      if (result.status === "rejected") throw result.reason;
      reports.push(result.value);
    }
  }
  const result = mergeGroupReports(reports);
  result.groupName = options.states.filter(state => stateIds.includes(state.id)).map(state => state.name).join(", ");
  result.seasonName = customRange ? "Calendar period" : annual ? `FY ${filter.financialYear}–${String(filter.financialYear! + 1).slice(-2)}` : `${season.name} ${season.year}`;
  result.months = months;
  result.filter = { ...filter, buckets: reports[0].filter.buckets, monthIds: chosen.map(month => month.id), includeUnplanned: reports.some(r => r.filter.includeUnplanned) };
  if (summary) {
    result.dealerSummaryLayout = filter.view === "month" ? "month" : !annual && filter.view === "total" ? "season" : "range";
    result.openingBalanceAvailable = result.dealerSummaryLayout !== "month" || !!monthSeason;
    if (result.dealerSummaryLayout === "month" && monthSeason) {
      const first = chosen[0];
      const previous = monthSeason.months.filter(month=>first && (monthKey(month) ?? month.id) < (monthKey(first) ?? first.id));
      result.openingDealerCredits = [];
      if (previous.length) {
        const opening = await getGroupReport(ctx,groupId,monthSeason.id,{
          ...filter, dealerSummary:false,financialYear:undefined,calendarFrom:undefined,calendarTo:undefined,
          view:"range",fromMonthId:previous[0].id,toMonthId:previous[previous.length-1].id,monthIds:[],groupBy:"dealer",
        });
        const existing = new Map((result.dealerProducts ?? []).map(row=>[`${row.dealerId}:${row.productId}`,row]));
        for (const row of opening.dealerProducts ?? []) {
          const key = `${row.dealerId}:${row.productId}`;
          let current = existing.get(key);
          if (!current) { current = {...row,planAmount:0,planNbv:0,actualQty:0,actualAmount:0,actualNbv:0,nbvPending:false};existing.set(key,current); }
          current.openingActualAmount=row.actualAmount;current.openingActualNbv=row.actualNbv;current.openingNbvPending=row.nbvPending;
        }
        result.dealerProducts=[...existing.values()];
        result.openingDealerCredits=opening.dealerCredits ?? [];
      }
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
        delete row.seasonQty; delete row.seasonAmount; delete row.plannedAllMonths; delete row.plannedAllMonthsAmount; delete row.seasonNbv; delete row.plannedAllMonthsNbv;
      }
      delete row.seasonSales; delete row.seasonSalesAmount; delete row.seasonUnits; delete row.planQty;
    }
    if (filter.groupBy === "dealer") delete result.creditDealerProducts;
    else { result.creditDealerProducts = rows; delete result.dealerProducts; }
  }
  for (const row of result.products) {
    row.contributions = [];
    row.drawer = row.drawer.filter(entry => [entry.seasonPlan,entry.seasonSales,entry.periodSales].some(value => value.qty || value.amount || value.nbv));
  }
  return result;
}
