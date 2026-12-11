import type { ReceiptPoint } from "./last-payment";

/** Business week of a day-of-month: Week 1 = 1–7 · Week 2 = 8–14 · Week 3 = 15–22 · Week 4 = 23–end. */
export function businessWeekOfDay(day: number): 1 | 2 | 3 | 4 {
  return day <= 7 ? 1 : day <= 14 ? 2 : day <= 22 ? 3 : 4;
}

/** First and last ISO day (YYYY-MM-DD) of a calendar month (month0 = 0–11). */
export function monthIsoBounds(year: number, month0: number) {
  const mm = String(month0 + 1).padStart(2, "0");
  const lastDay = new Date(Date.UTC(year, month0 + 1, 0)).getUTCDate();
  return { start: `${year}-${mm}-01`, end: `${year}-${mm}-${String(lastDay).padStart(2, "0")}` };
}

/**
 * Receipts actually collected in each business week of one calendar month: the sum of positive receipts
 * dated inside that week. Receipts outside the month are ignored. Credit notes (SR/CR) are not receipts
 * and are never part of this figure.
 */
export function receiptsByBusinessWeek(points: ReceiptPoint[], year: number, month0: number): Record<number, number> {
  const { start, end } = monthIsoBounds(year, month0);
  const out: Record<number, number> = {};
  for (const point of points) {
    const date = point.date.slice(0, 10);
    if (point.kind === "snapshot" || !(point.amount > 0) || date < start || date > end) continue;
    const week = businessWeekOfDay(Number(date.slice(8, 10)));
    out[week] = Math.round(((out[week] ?? 0) + point.amount) * 100) / 100;
  }
  return out;
}

/** Day Book SR/CR credit notes ({ "YYYY-MM-DD": amount }) summed per business week of one month; null/invalid → {}. */
export function srCrByBusinessWeek(days: unknown, year: number, month0: number): Record<number, number> {
  if (days == null || typeof days !== "object" || Array.isArray(days)) return {};
  const points = Object.entries(days as Record<string, unknown>).map(([date, amount]) => ({ date, amount: Number(amount) }));
  return receiptsByBusinessWeek(points, year, month0);
}
