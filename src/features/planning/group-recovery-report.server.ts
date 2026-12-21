import "server-only";
import type { AuthContext } from "@/lib/http";
import { ApiError } from "@/lib/http";
import { currentBusinessDate } from "@/lib/daily-work";
import { lastPaymentMonthEnd, paymentsThrough } from "@/lib/last-payment";
import { recoveryPaymentDetailsByDealer } from "@/lib/last-payment.server";
import { groupReportOptions } from "./group-report.server";
import { getGroupRecovery, type GroupRecovery } from "./group-recovery.server";
import { mergeRecoverySeason } from "./group-recovery-season";
import { calendarReportRange, financialYearMonths, monthKey } from "./group-report-period";
import type { OfficerRef, StatusBucket } from "./group-plan.server";

function collectOfficers(reports: readonly GroupRecovery[], rows: GroupRecovery["rows"]) {
  const distinct = <T extends { id: string }>(refs: T[]) => [...new Map(refs.map((ref) => [ref.id, ref])).values()];
  const buckets = ["approved", "submitted", "draft"] as const;
  const included: OfficerRef[] = rows.map((row) => ({ id: row.officerId, name: row.officerName }));
  const includedIds = new Set(included.map((officer) => officer.id));
  const excluded = distinct(reports.flatMap((report) => report.officers.excluded)
    .map((officer) => ({ ...officer, id: officer.id ?? officer.name })))
    .filter(({ id }) => !includedIds.has(id));
  return {
    total: includedIds.size + excluded.length,
    includedCount: includedIds.size,
    byBucket: {
      approved: distinct(reports.flatMap((report) => report.officers.byBucket[buckets[0]])),
      submitted: distinct(reports.flatMap((report) => report.officers.byBucket[buckets[1]])),
      draft: distinct(reports.flatMap((report) => report.officers.byBucket[buckets[2]])),
    },
    excluded,
    withUnplannedRecovery: distinct(reports.flatMap((report) => report.officers.withUnplannedRecovery ?? [])),
  };
}

/** One month for monthly/weekly detail, or all distinct calendar months of the selected season. */
export async function getGroupRecoveryReport(
  ctx: AuthContext, groupId: string, seasonId: string, monthId: string, buckets: StatusBucket[],
  officerId: string | undefined, unplanned: boolean, stateIds: string[], financialYear?: number,
  calendarRange?: { from: string; to: string }, { wholeSeason = false, weekly = false, payments = false } = {},
) {
  const options = await groupReportOptions(ctx, groupId, { includeClosedMonths: true });
  const ids = [...new Set(stateIds.length ? stateIds : [groupId])];
  if (ids.some((id) => !options.states.some((state) => state.id === id))) throw new ApiError(403, "Selected state is outside your access");
  if (financialYear !== undefined && (!Number.isInteger(financialYear) || financialYear < 2000 || financialYear > 2099)) throw new ApiError(422, "Choose a valid financial year");
  const season = options.seasons.find((source) => source.id === seasonId);
  if (!season) throw new ApiError(422, "Choose a season");
  let customRange: ReturnType<typeof calendarReportRange> | undefined;
  if (calendarRange) {
    try { customRange = calendarReportRange(calendarRange.from, calendarRange.to); }
    catch (error) { throw new ApiError(422, error instanceof Error ? error.message : "Choose valid From and To months"); }
  }
  const calendar = financialYear !== undefined || !!customRange;
  const seasonal = wholeSeason && !calendar;
  const months = customRange?.selected ?? (financialYear === undefined ? season.months : financialYearMonths(financialYear));
  const unique = new Map<string, (typeof months)[number]>();
  for (const month of months) {
    const key = monthKey(month) ?? month.id;
    if (!unique.has(key)) unique.set(key, month);
  }
  const uniqueMonths = [...unique.values()];
  const todayMonth = currentBusinessDate().slice(0, 7);
  const latestElapsed = uniqueMonths.findLast((month) => {
    const key = monthKey(month);
    return key !== null && key <= todayMonth;
  });
  const defaultDetail = latestElapsed ?? uniqueMonths[0];
  const explicitlySelected = months.find((month) => month.id === monthId);
  const selected = (explicitlySelected && unique.get(monthKey(explicitlySelected) ?? explicitlySelected.id))
    ?? (weekly ? defaultDetail : uniqueMonths[0]);
  const chosen = seasonal ? uniqueMonths : selected ? [selected] : [];

  const reports: GroupRecovery[] = [];
  const byMonth: Parameters<typeof mergeRecoverySeason>[0][number][] = [];
  // Bound concurrent state requests. A season uses its own month IDs, including closed months.
  for (const month of chosen) {
    const key = monthKey(month);
    const source = !calendar ? season : [season, ...options.seasons.filter((item) => item.id !== season.id)]
      .find((item) => item.months.some((candidate) => key && monthKey(candidate) === key));
    const realMonth = !calendar ? month : source?.months.find((candidate) => key && monthKey(candidate) === key);
    const monthReports: GroupRecovery[] = [];
    if (source && realMonth) {
      for (let index = 0; index < ids.length; index += 4) {
        monthReports.push(...await Promise.all(ids.slice(index, index + 4).map((id) =>
          getGroupRecovery(ctx, id, source.id, realMonth.id, buckets, officerId, unplanned, { historical: true, weekly: weekly && !seasonal }),
        )));
      }
    }
    reports.push(...monthReports);
    byMonth.push({ key: key ?? month.id, rows: monthReports.flatMap((report) => report.rows) });
  }
  const rows = seasonal ? mergeRecoverySeason(byMonth) : byMonth.flatMap((month) => month.rows);
  const throughMonth = chosen.at(-1);
  const through = throughMonth ? lastPaymentMonthEnd(throughMonth) : null;
  if (payments && officerId && through && rows.length) {
    const dealers = rows.flatMap((row) => row.dealers);
    const lastPayments = await recoveryPaymentDetailsByDealer([...new Set(dealers.map((dealer) => dealer.dealerId))], through);
    for (const dealer of dealers) {
      const payment = lastPayments.get(dealer.dealerId);
      dealer.lastPayment = payment?.latest ?? null;
      dealer.recentPayments = payment?.payments ?? [];
    }
  }
  const seasonTitle = `${season.name} ${season.year}`;
  const seasonMonthId = seasonal ? "" : selected?.id ?? "";
  return {
    wholeSeason: seasonal,
    paymentThrough: payments ? paymentsThrough(through, currentBusinessDate()) : null,
    seasonName: customRange ? "Selected period" : financialYear === undefined ? seasonTitle : `FY ${financialYear}–${String(financialYear + 1).slice(-2)}`,
    groupName: options.states.filter((state) => ids.includes(state.id)).map((state) => state.name).join(", "),
    months: uniqueMonths,
    seasonMonthId,
    defaultDetailMonthId: defaultDetail?.id ?? "",
    monthName: seasonal ? "Whole Season" : selected?.name ?? "",
    weekCount: reports[0]?.weekCount ?? 4,
    filter: { buckets, seasonMonthId, includeUnplanned: unplanned },
    officers: collectOfficers(reports, rows),
    rows,
  };
}
