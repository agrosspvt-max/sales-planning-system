import { cents } from "./billwise";

/**
 * A Tally read that found exactly what the plan's latest outstanding copy already holds adds no new copy: the
 * copy it confirms is marked with this instead. The copy's own read date and time then move to the newest read
 * (every "as of" shown comes from them), and `firstObservedAt` keeps when these figures were first seen.
 */
export interface UnchangedRead {
  firstObservedAt: string | null;
  /** When the newest read that changed nothing was saved. */
  publishedAt: string;
}

function parse(summary: string | null): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(summary ?? "null");
    return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

const time = (value: unknown) => typeof value === "string" && !Number.isNaN(Date.parse(value));

export function unchangedRead(summary: string | null): UnchangedRead | null {
  const value = parse(summary)?.unchangedRead as UnchangedRead | undefined;
  return value && time(value.publishedAt) && (value.firstObservedAt === null || time(value.firstObservedAt)) ? value : null;
}

/** The copy's summary after one more read that changed nothing. Null when it cannot be marked: save a copy then. */
export function markUnchanged(summary: string | null, read: { observedAt: Date | null; now: Date; heldDealers: number }) {
  const value = parse(summary);
  if (!value) return null;
  const earlier = unchangedRead(summary);
  const mark: UnchangedRead = {
    firstObservedAt: earlier ? earlier.firstObservedAt : (read.observedAt?.toISOString() ?? null),
    publishedAt: read.now.toISOString(),
  };
  return JSON.stringify({ ...value, heldDealers: read.heldDealers, unchangedRead: mark });
}

type CopyDealer = { dealerId: string; outstanding: string; overdue: string; due: string; running: string };
type CopyBill = { dealerId: string; refNo: string | null; billDate: Date | null; dueDate: Date | null; amount: string; bucket: string };

const same = (a: string[], b: string[]) => {
  if (a.length !== b.length) return false;
  const [x, y] = [[...a].sort(), [...b].sort()];
  return x.every((value, i) => value === y[i]);
};
const day = (date: Date | null) => date?.toISOString().slice(0, 10) ?? null;

export const sameDealers = (a: CopyDealer[], b: CopyDealer[]) => {
  const key = (d: CopyDealer) =>
    JSON.stringify([d.dealerId, ...[d.outstanding, d.overdue, d.due, d.running].map((x) => cents(x).toString())]);
  return same(a.map(key), b.map(key));
};
/** Every pending bill, repeated ones included: two equal bills are not one. */
export const sameBills = (a: CopyBill[], b: CopyBill[]) => {
  const key = (x: CopyBill) =>
    JSON.stringify([x.dealerId, x.refNo, day(x.billDate), day(x.dueDate), cents(x.amount).toString(), x.bucket]);
  return same(a.map(key), b.map(key));
};
export const sameUnavailable = (summary: string | null, ids: string[]) => {
  const saved = parse(summary)?.zeroedUnavailableDealerIds;
  return Array.isArray(saved) && same(saved.map(String), ids);
};
