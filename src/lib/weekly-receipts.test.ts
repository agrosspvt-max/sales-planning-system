/** Week View "This Week's Recovery": receipts bucketed into business weeks of the plan month. */
import assert from "node:assert/strict";
import { businessWeekOfDay, monthIsoBounds, receiptsByBusinessWeek } from "./weekly-receipts";

assert.deepEqual([1, 7, 8, 14, 15, 22, 23, 31].map(businessWeekOfDay), [1, 1, 2, 2, 3, 3, 4, 4], "week boundaries match Week 1–4 (1–7, 8–14, 15–22, 23–end)");
assert.deepEqual(monthIsoBounds(2028, 1), { start: "2028-02-01", end: "2028-02-29" }, "leap February ends on the 29th");
assert.deepEqual(monthIsoBounds(2026, 11), { start: "2026-12-01", end: "2026-12-31" });

const byWeek = receiptsByBusinessWeek([
  { date: "2026-12-07", amount: 100 },
  { date: "2026-12-08", amount: 50.25 },
  { date: "2026-12-08", amount: 49.75 },
  { date: "2026-12-22", amount: 10 },
  { date: "2026-12-23", amount: 5 },
  { date: "2026-12-31", amount: 5 },
  { date: "2026-11-30", amount: 999 }, // previous month
  { date: "2027-01-01", amount: 999 }, // next month
  { date: "2026-12-10", amount: 0 },
  { date: "2026-12-10", amount: -40 },
  { date: "2026-12-12", amount: 777, kind: "snapshot" }, // stored summary, never an individual receipt
], 2026, 11);
assert.deepEqual(byWeek, { 1: 100, 2: 100, 3: 10, 4: 10 }, "only positive individual receipts inside the month, summed per week");
assert.deepEqual(receiptsByBusinessWeek([], 2026, 11), {}, "no receipts → nothing collected");
console.log("weekly-receipts.test.ts — all assertions passed");
