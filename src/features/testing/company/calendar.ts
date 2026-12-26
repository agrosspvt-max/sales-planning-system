import { yearFirstDay } from "../../tally/company-year";

/** The dummy company's dates, all worked out from today so its history always ends now. Days are "YYYY-MM-DD", months "YYYY-MM". */
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const addMonths = (month: string, n: number) => new Date(Date.UTC(+month.slice(0, 4), +month.slice(5, 7) - 1 + n, 1)).toISOString().slice(0, 7);
export const lastDay = (month: string) => addDays(`${addMonths(month, 1)}-01`, -1);
export const weekday = (day: string) => new Date(`${day}T00:00:00Z`).getUTCDay();
/** Officers work Monday to Saturday. */
export const isWorkingDay = (day: string) => weekday(day) !== 0;
/** A moment on an Indian day. */
export const at = (day: string, time: string) => new Date(`${day}T${time}:00+05:30`);
export const monthName = (month: string) => new Date(`${month}-01T00:00:00Z`).toLocaleString("en-GB", { month: "long", timeZone: "UTC" });

export interface SeasonSpec { name: string; from: string; to: string; months: string[] }
/** Kharif runs April to September, Rabi October to March. */
export function seasonOf(month: string): SeasonSpec {
  const m = +month.slice(5, 7), y = +month.slice(0, 4);
  const kharif = m >= 4 && m <= 9;
  const from = kharif ? `${y}-04` : `${m >= 10 ? y : y - 1}-10`;
  return { name: kharif ? "Kharif" : "Rabi", from, to: addMonths(from, 5), months: Array.from({ length: 6 }, (_, i) => addMonths(from, i)) };
}
export interface Timeline {
  today: string;
  month: string;
  previous: SeasonSpec;
  current: SeasonSpec;
  next: SeasonSpec;
  /** Months with finished business to show, oldest first, ending with this month. */
  active: string[];
  /** First day of the present financial year. */
  yearStart: string;
  /** First day of the Tally books: the financial year in which the history shown begins. From April to September that is the year before. */
  bookStart: string;
  /** First day with daily work history: at least 60 days back. */
  dailyFrom: string;
}
export function timeline(today: string): Timeline {
  const month = today.slice(0, 7), current = seasonOf(month);
  // This season so far and the two months before it.
  const start = addMonths(current.from, -2);
  const active: string[] = [];
  for (let m = start; m <= month; m = addMonths(m, 1)) active.push(m);
  return { today, month, current, previous: seasonOf(addMonths(current.from, -1)), next: seasonOf(addMonths(current.to, 1)), active, yearStart: yearFirstDay(today), bookStart: yearFirstDay(`${start}-01`), dailyFrom: addDays(today, -63) };
}
