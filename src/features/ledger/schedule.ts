/** When the office connector reads something for Dealers & Ledgers that nobody has asked for (pure). */
import { monthEnd, monthsBetween, previousMonth } from "./statement";

export const COMPANY_YEAR = { from: "2026-04-01", to: "2027-03-31" };
/**
 * More ledgers than this disagreeing with Tally at once is a fault in how balances are read, not entries
 * changed in Tally: reading dealers one by one, or old months again, would only load the office computer.
 */
export const WIDESPREAD = 25;
const DAY = 24 * 60 * 60_000;

/**
 * The closed month to read next through the Daybook, for the ledger alone. The open month needs nothing
 * here: every ordinary Daybook read brings its ledger entries along.
 */
export function nextClosedMonth(
  today: string,
  now: Date,
  saved: { monthKey: string; throughDate: string; observedAt: Date }[],
  recentlyTried: ReadonlySet<string>,
  /** Some balance does not agree with the transactions, so an older month may have changed in Tally. */
  mismatch: boolean,
): string | null {
  const have = new Map(saved.map((m) => [m.monthKey, m]));
  const age = (m: string) => +now - +have.get(m)!.observedAt;
  // Only a connector that sends ledger entries is asked for more of them.
  if (![...have.keys()].some((m) => age(m) < DAY && m >= previousMonth(today.slice(0, 7)))) return null;
  const last = today > COMPANY_YEAR.to ? COMPANY_YEAR.to : today;
  if (last < COMPANY_YEAR.from) return null;
  const closed = monthsBetween(COMPANY_YEAR.from, last)
    .filter((m) => monthEnd(m) < today && !recentlyTried.has(m))
    .reverse(); // newest first
  const previous = previousMonth(today.slice(0, 7));
  return (
    closed.find((m) => !have.has(m) || have.get(m)!.throughDate < monthEnd(m)) ??
    // Back-dated entries: last month daily, older ones weekly, or daily while something does not agree.
    closed.filter((m) => age(m) >= (m === previous || mismatch ? DAY : 7 * DAY)).sort((a, b) => age(b) - age(a))[0] ??
    null
  );
}

/** Balances are read as of the day before, which no longer changes with every voucher entered. */
export function balanceDay(today: string): string | null {
  if (today < COMPANY_YEAR.from) return null;
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
  return [[yesterday, COMPANY_YEAR.from].sort()[1], COMPANY_YEAR.to].sort()[0];
}
