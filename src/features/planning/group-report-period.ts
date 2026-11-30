import type { GroupPlanFilter } from "./group-plan.server";

export interface ReportMonth { id: string; name: string; order: number; calendarYear?: number | null; calendarMonth?: number | null }
export interface ReportSeason { id: string; name: string; year: number; status: string; months: ReportMonth[] }
export const monthKey = (m: ReportMonth) => m.calendarYear && m.calendarMonth ? `${m.calendarYear}-${String(m.calendarMonth).padStart(2, "0")}` : null;
export function financialYearMonths(year: number): (ReportMonth & { calendarMonth: number; calendarYear: number })[] {
  return Array.from({ length: 12 }, (_, i) => {
    const month = (i + 3) % 12 + 1, calendarYear = year + (i >= 9 ? 1 : 0);
    const id = `${calendarYear}-${String(month).padStart(2, "0")}`;
    return { id, calendarMonth: month, calendarYear, order: i + 1, name: new Date(Date.UTC(calendarYear, month - 1)).toLocaleDateString("en-IN", { month: "short", year: "numeric", timeZone: "UTC" }) };
  });
}
export function selectedReportMonths(months: ReportMonth[], filter: GroupPlanFilter) {
  if (filter.view === "total") return months;
  const from = months.findIndex(m => m.id === filter.fromMonthId);
  const to = months.findIndex(m => m.id === filter.toMonthId);
  if (filter.fromMonthId !== undefined) {
    const a = Math.max(0, from), b = to < 0 ? months.length - 1 : to;
    return filter.view === "month" ? months.slice(a, a + 1) : months.slice(Math.min(a, b), Math.max(a, b) + 1);
  }
  return months.filter(m => filter.monthIds.includes(m.id));
}

export function configuredSeasonMonths<T extends ReportMonth>(season: {
  startMonth?: number | null; startYear?: number | null; endMonth?: number | null; endYear?: number | null; months: T[];
}): T[] {
  const { startMonth, startYear, endMonth, endYear } = season;
  if (!startMonth || !startYear || !endMonth || !endYear) return season.months;
  const start = startYear * 12 + startMonth, end = endYear * 12 + endMonth;
  return season.months.filter(m => {
    if (!m.calendarYear || !m.calendarMonth) return false;
    const key = m.calendarYear * 12 + m.calendarMonth;
    return key >= start && key <= end;
  });
}
