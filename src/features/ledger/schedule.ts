/** Which month the office connector should read next when nobody has asked for one (pure). */
import { monthsBetween, monthEnd } from "./statement";

export const COMPANY_YEAR = { from: "2026-04-01", to: "2027-03-31" };
const CURRENT_EVERY = 30 * 60_000;
const CLOSED_EVERY = 24 * 60 * 60_000;

export function nextLedgerMonth(
  today: string,
  now: Date,
  saved: { monthKey: string; throughDate: string; publishedAt: Date }[],
  recentlyFailed: ReadonlySet<string>,
): string | null {
  if (today < COMPANY_YEAR.from) return null;
  const last = today > COMPANY_YEAR.to ? COMPANY_YEAR.to : today;
  const months = monthsBetween(COMPANY_YEAR.from, last).reverse(); // newest first
  const have = new Map(saved.map((m) => [m.monthKey, m]));
  const ready = months.filter((m) => !recentlyFailed.has(m));
  const age = (m: string) => +now - +have.get(m)!.publishedAt;
  const current = today.slice(0, 7);
  return (
    // The open month first, then anything never read or read before its month ended.
    ready.find((m) => m === current && (!have.has(m) || age(m) >= CURRENT_EVERY)) ??
    ready.find((m) => m !== current && (!have.has(m) || have.get(m)!.throughDate < monthEnd(m))) ??
    // Closed months are re-read daily, so back-dated entries in Tally arrive.
    ready.filter((m) => m !== current && age(m) >= CLOSED_EVERY).sort((a, b) => age(b) - age(a))[0] ??
    null
  );
}
