/** When the office connector reads something for Dealers & Ledgers that nobody has asked for (pure). */
import { monthEnd, monthsBetween, previousMonth } from "./statement";

export const COMPANY_YEAR = { from: "2026-04-01", to: "2027-03-31" };
/**
 * More ledgers than this disagreeing with Tally at once is a fault in how balances are read, not entries
 * changed in Tally, so every balance is read again instead of those that differ.
 */
export const WIDESPREAD = 25;
const DAY = 24 * 60 * 60_000;

/**
 * The closed month to read next through the Daybook, for the ledger alone: one never read, or last read
 * before it was over. After that a closed month is read again only when somebody asks, to keep the office
 * computer free. The open month needs nothing here: every ordinary Daybook read brings its entries along.
 */
export function nextClosedMonth(
  today: string,
  now: Date,
  saved: { monthKey: string; throughDate: string; observedAt: Date }[],
  recentlyTried: ReadonlySet<string>,
): string | null {
  const have = new Map(saved.map((m) => [m.monthKey, m]));
  // Only a connector that sends ledger entries is asked for more of them.
  if (![...have.values()].some((m) => +now - +m.observedAt < DAY && m.monthKey >= previousMonth(today.slice(0, 7)))) return null;
  const last = today > COMPANY_YEAR.to ? COMPANY_YEAR.to : today;
  if (last < COMPANY_YEAR.from) return null;
  const complete = (m: string) => {
    const read = have.get(m);
    return !!read && read.throughDate >= monthEnd(m) && +read.observedAt >= Date.parse(`${monthEnd(m)}T00:00:00+05:30`) + DAY;
  };
  return (
    monthsBetween(COMPANY_YEAR.from, last)
      .filter((m) => monthEnd(m) < today && !recentlyTried.has(m) && !complete(m))
      .at(-1) ?? null // newest first
  );
}

/** Balances are read as of the day before, which no longer changes with every voucher entered. */
export function balanceDay(today: string): string | null {
  if (today < COMPANY_YEAR.from) return null;
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
  return [[yesterday, COMPANY_YEAR.from].sort()[1], COMPANY_YEAR.to].sort()[0];
}
