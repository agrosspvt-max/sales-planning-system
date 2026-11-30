import type { ReportSeason } from "./group-report-period";

export type ReportPeriod =
  | { kind: "season"; seasonId: string }
  | { kind: "financial-year"; year: number }
  | { kind: "month"; year: number; month: number }
  | { kind: "range"; from: string; to: string };
export const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];
export const calendarKey = (year: number, month: number) =>
  `${year}-${String(month).padStart(2, "0")}`;
export const fiscalYearForMonth = (year: number, month: number) => year - (month < 4 ? 1 : 0);
export const calendarLabel = (key: string) =>
  `${MONTH_LABELS[Number(key.slice(5)) - 1]?.slice(0, 3) ?? ""} ${key.slice(0, 4)}`;
export function shiftReportMonth(
  value: Extract<ReportPeriod, { kind: "month" }>,
  delta: number,
): ReportPeriod {
  const index = value.year * 12 + value.month - 1 + delta;
  return { kind: "month", year: Math.floor(index / 12), month: (index % 12) + 1 };
}
export function reportPeriodLabel(value: ReportPeriod, seasons: ReportSeason[]) {
  if (value.kind === "season") {
    const season = seasons.find((row) => row.id === value.seasonId);
    return season ? `${season.name} ${season.year}` : "Choose period";
  }
  if (value.kind === "financial-year")
    return `FY ${value.year}–${String(value.year + 1).slice(-2)}`;
  if (value.kind === "month") return `${MONTH_LABELS[value.month - 1]} ${value.year}`;
  return `${calendarLabel(value.from)} – ${calendarLabel(value.to)}`;
}
export function reportPeriodQuery(value: ReportPeriod, fallbackSeason: string) {
  const base = {
    seasonId: fallbackSeason,
    view: "total" as "total" | "month" | "range",
    financialYear: "",
    fromMonth: "",
    toMonth: "",
    calendarFrom: "",
    calendarTo: "",
  };
  if (value.kind === "season") return { ...base, seasonId: value.seasonId };
  if (value.kind === "financial-year") return { ...base, financialYear: String(value.year) };
  if (value.kind === "month")
    return {
      ...base,
      financialYear: String(fiscalYearForMonth(value.year, value.month)),
      view: "month" as const,
      fromMonth: calendarKey(value.year, value.month),
    };
  const [from, to] = [value.from, value.to].sort();
  const firstFY = fiscalYearForMonth(Number(from.slice(0, 4)), Number(from.slice(5))),
    lastFY = fiscalYearForMonth(Number(to.slice(0, 4)), Number(to.slice(5)));
  return firstFY === lastFY
    ? {
        ...base,
        financialYear: String(firstFY),
        view: "range" as const,
        fromMonth: from,
        toMonth: to,
      }
    : {
        ...base,
        view: "range" as const,
        calendarFrom: from,
        calendarTo: to,
        fromMonth: from,
        toMonth: to,
      };
}
export type ReportPeriodQuery = ReturnType<typeof reportPeriodQuery>;
