/** When the office connector reads something for Dealers & Ledgers that nobody has asked for (pure). */
import { monthEnd, monthName, monthsBetween, previousMonth } from "./statement";

export const COMPANY_YEAR = { from: "2026-04-01", to: "2027-03-31" };
/**
 * More ledgers than this disagreeing with Tally at once is a fault in how balances are read, not entries
 * changed in Tally, so every balance is read again instead of those that differ.
 */
export const WIDESPREAD = 25;
const DAY = 24 * 60 * 60_000;

export interface SavedMonth { monthKey: string; throughDate: string; observedAt: Date }

/** Whether a month was saved whole: up to its last day, and read after that day was over. */
export const savedWhole = (read: SavedMonth | undefined) =>
  !!read && read.throughDate >= monthEnd(read.monthKey) && +read.observedAt >= Date.parse(`${monthEnd(read.monthKey)}T00:00:00+05:30`) + DAY;

/** How long after a closed month's failed read it is tried once more. */
export const TRY_AGAIN = 60 * 60_000;

/**
 * The closed months whose last read failed and is due its one more try. `jobs` are newest first and hold
 * only closed months read for the ledger. A read somebody asked for and its second try are told apart by
 * counting: after an odd number of failures in a row the second try is still owed, after an even one it was
 * made. A failure of more than a day ago is left alone.
 */
export function monthsToTryAgain(now: Date, saved: SavedMonth[], jobs: { monthKey: string; status: string; completedAt: Date | null }[]): Set<string> {
  const due = new Set<string>();
  for (const monthKey of new Set(jobs.map((j) => j.monthKey))) {
    const tries = jobs.filter((j) => j.monthKey === monthKey);
    const success = tries.findIndex((j) => j.status !== "FAILED");
    const failures = success < 0 ? tries.length : success;
    const failedAt = tries[0].completedAt;
    if (failures % 2 === 0 || !failedAt) continue;
    const since = +now - +failedAt;
    const readSince = saved.some((m) => m.monthKey === monthKey && m.observedAt > failedAt);
    if (since >= TRY_AGAIN && since < DAY && !readSince) due.add(monthKey);
  }
  return due;
}

/**
 * The closed month to read next through the Daybook, for the ledger alone: one never read, last read before
 * it was over, or due another try (`tryAgain`). Otherwise a closed month is read again only when somebody
 * asks, to keep the office computer free. The open month needs nothing here: every ordinary Daybook read
 * brings its entries along.
 */
export function nextClosedMonth(
  today: string,
  now: Date,
  saved: SavedMonth[],
  recentlyTried: ReadonlySet<string>,
  tryAgain: ReadonlySet<string> = new Set(),
): string | null {
  const have = new Map(saved.map((m) => [m.monthKey, m]));
  // Only a connector that sends ledger entries is asked for more of them.
  if (![...have.values()].some((m) => +now - +m.observedAt < DAY && m.monthKey >= previousMonth(today.slice(0, 7)))) return null;
  const last = today > COMPANY_YEAR.to ? COMPANY_YEAR.to : today;
  if (last < COMPANY_YEAR.from) return null;
  return (
    monthsBetween(COMPANY_YEAR.from, last)
      .filter((m) => monthEnd(m) < today && !recentlyTried.has(m) && (tryAgain.has(m) || !savedWhole(have.get(m))))
      .at(-1) ?? null // newest first
  );
}

/** Balances are read as of the day before, which no longer changes with every voucher entered. */
export function balanceDay(today: string): string | null {
  if (today < COMPANY_YEAR.from) return null;
  const yesterday = new Date(Date.parse(today) - DAY).toISOString().slice(0, 10);
  return [[yesterday, COMPANY_YEAR.from].sort()[1], COMPANY_YEAR.to].sort()[0];
}

/** What the page says about months whose last read failed: nothing when none did. */
export function failedReadNote(failed: { monthKey: string; error: string | null }[]): string | null {
  if (!failed.length) return null;
  const names = failed.map((f) => f.monthKey).sort().map(monthName);
  const months = names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : names[0];
  const codes = [...new Set(failed.map((f) => f.error ?? "UNKNOWN"))];
  const away = codes.every((c) => /^TALLY_(CONNECT|EMPTY|UNAVAILABLE|REQUEST_TIMEOUT)|^CURL_PROCESS_TIMEOUT/.test(c));
  return `${months} could not be read from Tally${away ? " because it closed or did not answer" : ""}. Figures saved earlier are shown. (${codes.join(", ")})`;
}
