import "server-only";
import type { AuthContext } from "@/lib/http";
import { ApiError } from "@/lib/http";
import { groupReportOptions } from "./group-report.server";
import { getGroupRecovery } from "./group-recovery.server";
import { calendarReportRange, financialYearMonths, monthKey } from "./group-report-period";
import type { StatusBucket } from "./group-plan.server";

/** Recovery keeps its existing month/week views; shared state/year scope supplies its month choices. */
export async function getGroupRecoveryReport(ctx: AuthContext, groupId: string, seasonId: string, monthId: string, buckets: StatusBucket[], officerId: string | undefined, unplanned: boolean, stateIds: string[], financialYear?: number, calendarRange?: {from:string;to:string}) {
  const options = await groupReportOptions(ctx,groupId);
  const ids = [...new Set(stateIds.length ? stateIds : [groupId])];
  if (ids.some(id => !options.states.some(state => state.id === id))) throw new ApiError(403,"Selected state is outside your access");
  if (financialYear !== undefined && (!Number.isInteger(financialYear) || financialYear < 2000 || financialYear > 2099)) throw new ApiError(422,"Choose a valid financial year");
  const season = options.seasons.find(source => source.id === seasonId);
  if (!season) throw new ApiError(422,"Choose a season");
  let customRange: ReturnType<typeof calendarReportRange> | undefined;
  if (calendarRange) {
    try { customRange = calendarReportRange(calendarRange.from, calendarRange.to); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Choose valid From and To months"); }
  }
  const calendar = financialYear !== undefined || !!customRange;
  const months = customRange?.selected ?? (financialYear === undefined ? season.months : financialYearMonths(financialYear));
  const selected = months.find(month => month.id === monthId) ?? months[0];
  const key = selected ? monthKey(selected) : null;
  const source = !calendar ? season : options.seasons.find(source => source.status === "OPEN" && source.months.some(month => monthKey(month) === key)) ?? options.seasons.find(source => source.months.some(month => monthKey(month) === key));
  const realMonth = source?.months.find(month => monthKey(month) === key);
  const results = [];
  for (const id of ids) results.push(await getGroupRecovery(ctx,id,source?.id ?? seasonId,realMonth?.id ?? "",buckets,officerId,unplanned));
  const result = results[0];
  result.rows = realMonth ? results.flatMap(report => report.rows) : [];
  result.months = months; result.seasonMonthId = selected?.id ?? ""; result.monthName = selected?.name ?? "";
  result.seasonName = customRange ? "Selected period" : financialYear === undefined ? result.seasonName : `FY ${financialYear}–${String(financialYear+1).slice(-2)}`;
  result.groupName = options.states.filter(state => ids.includes(state.id)).map(state => state.name).join(", ");
  result.officers = {
    total: results.reduce((sum,r) => sum+r.officers.total,0), includedCount: results.reduce((sum,r) => sum+r.officers.includedCount,0),
    byBucket: { approved: results.flatMap(r => r.officers.byBucket.approved), submitted: results.flatMap(r => r.officers.byBucket.submitted), draft: results.flatMap(r => r.officers.byBucket.draft) },
    excluded: results.flatMap(r => r.officers.excluded), withUnplannedRecovery: results.flatMap(r => r.officers.withUnplannedRecovery ?? []),
  };
  if (!realMonth) { result.officers.includedCount = 0; result.officers.byBucket = { approved: [], submitted: [], draft: [] }; result.officers.withUnplannedRecovery = []; }
  return result;
}
