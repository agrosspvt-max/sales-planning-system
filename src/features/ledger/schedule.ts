/** Which month the office connector should read next when nobody has asked for one (pure). */
import { monthsBetween, monthEnd } from "./statement";

export const COMPANY_YEAR = { from: "2026-04-01", to: "2027-03-31" };
/** The open month is read as often as Aging, Sales and Daybook read it. */
const CURRENT_EVERY = 15 * 60_000;
/** Pause after a published read, so one large month cannot keep Tally busy or hold up the other months. */
const REST = 5 * 60_000;
const CLOSED_EVERY = 24 * 60 * 60_000;

export function nextLedgerMonth(
  today: string,
  now: Date,
  saved: { monthKey: string; throughDate: string; observedAt: Date; publishedAt: Date }[],
  recentlyFailed: ReadonlySet<string>,
  /** When Sales or Daybook last brought in each month. A ledger month read before that is behind them. */
  othersRead: ReadonlyMap<string, Date> = new Map(),
): string | null {
  if (today < COMPANY_YEAR.from) return null;
  const last = today > COMPANY_YEAR.to ? COMPANY_YEAR.to : today;
  const months = monthsBetween(COMPANY_YEAR.from, last).reverse(); // newest first
  const have = new Map(saved.map((m) => [m.monthKey, m]));
  const ready = months.filter((m) => !recentlyFailed.has(m));
  const age = (m: string) => +now - +have.get(m)!.publishedAt;
  const current = today.slice(0, 7);
  const behind = (m: string) => {
    const others = othersRead.get(m);
    return !!others && others > have.get(m)!.observedAt && age(m) >= REST;
  };
  return (
    // The open month first, then anything never read or read before its month ended.
    ready.find((m) => m === current && (!have.has(m) || behind(m) || age(m) >= CURRENT_EVERY)) ??
    ready.find((m) => m !== current && (!have.has(m) || have.get(m)!.throughDate < monthEnd(m))) ??
    // A closed month that someone refreshed in Sales or Daybook follows them here.
    ready.find((m) => m !== current && behind(m)) ??
    // Closed months are re-read daily, so back-dated entries in Tally arrive.
    ready.filter((m) => m !== current && age(m) >= CLOSED_EVERY).sort((a, b) => age(b) - age(a))[0] ??
    null
  );
}
