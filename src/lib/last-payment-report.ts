/**
 * Last Payment Report — PURE helpers (no DB, no React). The Last Payment value itself is NOT computed here: it comes
 * from the same selector Recovery Planning uses (see last-payment.server.ts). This file only derives the report's
 * "Days" column from it, orders rows, and parses the report's (deliberately tiny) query parameters.
 */

import { formatDateTimeDMY } from "./date-format";

export type DaysSort = "days_asc" | "days_desc";
export const DEFAULT_DAYS_SORT: DaysSort = "days_desc"; // longest since last payment first
export const REPORT_DEFAULT_PAGE_SIZE = 50;

export interface LastPaymentReportRow {
  dealerId: string;
  party: string;
  /** The dealer's CURRENT master-data status (Dealer.status: PENDING | ACTIVE | INACTIVE | DEFAULTER). */
  status: string;
  state: string | null;
  territory: string | null;
  salesOfficer: string | null;
  /** "YYYY-MM-DD" of the receipt chosen by the existing Last Payment logic, else null. */
  lastPaymentDate: string | null;
  /** Credit amount of THAT same receipt, else null. */
  amount: number | null;
  /** Calendar days from lastPaymentDate to today; null when there is no payment (never invented). */
  days: number | null;
  /** Derived on the server from the SAME `days` (see billingStatusOf): Open (≤ 45) | Blocked | Billing Exception | Unavailable (no payment date). */
  billingStatus: BillingStatus;
  /** How many CURRENT billing exceptions the dealer has (0 when none). Only meaningful while Days > 45. */
  currentExceptions: number;
}

import { dealerStatusLabel } from "./dealer-status";
import { BILLING_STATUS_LABEL, type BillingStatus } from "./billing-exception";

const DAY_MS = 86_400_000;
const utcMidnight = (isoDate: string) => Date.parse(`${isoDate.slice(0, 10)}T00:00:00Z`);

/** Whole calendar days from `from` to `to` (both "YYYY-MM-DD"); time of day and timezone play no part. */
export function calendarDaysBetween(from: string, to: string): number {
  return Math.round((utcMidnight(to) - utcMidnight(from)) / DAY_MS);
}

/** TODAY − LAST PAYMENT DATE, or null when the dealer has no Last Payment. */
export function daysSincePayment(lastPaymentDate: string | null | undefined, today: string): number | null {
  return lastPaymentDate ? calendarDaysBetween(lastPaymentDate, today) : null;
}

/**
 * Order rows by Days, NUMERICALLY. Dealers without a payment (days = null) are kept together at the END for both
 * directions — never treated as 0 — and ties fall back to Party then dealer id so the order is stable.
 */
export function sortByDays<T extends { days: number | null; party: string; dealerId: string }>(rows: readonly T[], sort: DaysSort): T[] {
  const dir = sort === "days_asc" ? 1 : -1;
  return [...rows].sort((a, b) => {
    if (a.days === null || b.days === null) {
      if (a.days === b.days) return a.party.localeCompare(b.party) || a.dealerId.localeCompare(b.dealerId);
      return a.days === null ? 1 : -1;
    }
    return dir * (a.days - b.days) || a.party.localeCompare(b.party) || a.dealerId.localeCompare(b.dealerId);
  });
}

/** Case-insensitive Party-name search. */
export function matchesParty(party: string, search: string): boolean {
  const q = search.trim().toLocaleLowerCase();
  return !q || party.toLocaleLowerCase().includes(q);
}

/* ------------------------------ column filters (Party / State / Territory / Sales Officer) ------------------------------ */

/** `billing` = the computed Billing Status (Last Payment tab's header filter). Unlike the other keys it is not master data: it is applied to the derived rows, after the payment lookup. */
/** `authBy` = the Auth Person saved on each exception (Billing Exception tabs only; applied to exception rows, one row per exception). */
export type ReportFilterKey = "party" | "status" | "state" | "territory" | "officer" | "billing" | "authBy";
export const REPORT_FILTER_KEYS: readonly ReportFilterKey[] = ["party", "status", "state", "territory", "officer", "billing", "authBy"];
export const AUTH_FILTER_OPTIONS: { value: string; label: string }[] = [{ value: "Varun sir", label: "Varun sir" }, { value: "Tej Sir", label: "Tej Sir" }];
/** Narrow exception rows to the selected Auth Person(s) (OR within the column). Each exception is judged on its OWN saved value; no selection = no filtering. */
export function applyAuthByFilter<T extends { authPerson: string | null }>(rows: readonly T[], filters: ReportFilters): T[] {
  const selected = filters.authBy ?? [];
  return selected.length === 0 ? [...rows] : rows.filter((r) => r.authPerson !== null && selected.includes(r.authPerson));
}
export const BILLING_FILTER_OPTIONS: { value: string; label: string }[] = [
  { value: "OPEN", label: "Open" }, { value: "BLOCKED", label: "Blocked" }, { value: "BILLING_EXCEPTION", label: "Billing Exception" }, { value: "UNAVAILABLE", label: "Unavailable" },
];
/** Narrow derived rows to the selected Billing Status values (OR within the column). No selection = no filtering. */
export function applyBillingStatusFilter<T extends { billingStatus: string }>(rows: readonly T[], filters: ReportFilters): T[] {
  const selected = filters.billing ?? [];
  return selected.length === 0 ? [...rows] : rows.filter((r) => selected.includes(r.billingStatus));
}
export type ReportFilters = Partial<Record<ReportFilterKey, string[]>>;

/** The master-data part of a report row — what the column filters read. Filter values: dealer id, status, state, territory, officer id. */
export interface ReportFilterable {
  dealerId: string;
  party: string;
  status: string;
  state: string | null;
  territory: string | null;
  salesOfficer: string | null;
  salesOfficerId: string | null;
}
export type ReportFilterOptions = Record<ReportFilterKey, { value: string; label: string }[]>;

const filterValue = (row: ReportFilterable, key: ReportFilterKey): string =>
  key === "party" ? row.dealerId : key === "status" ? row.status : key === "state" ? (row.state ?? "") : key === "territory" ? (row.territory ?? "") : (row.salesOfficerId ?? "");

/** OR within a column, AND across columns. A row missing a column's value never matches an active filter on it. */
export function applyReportFilters<T extends ReportFilterable>(rows: readonly T[], filters: ReportFilters): T[] {
  const active = REPORT_FILTER_KEYS.filter((key) => key !== "billing" && key !== "authBy" && (filters[key]?.length ?? 0) > 0); // master-data columns only; Billing Status is applied to the derived rows
  if (active.length === 0) return [...rows];
  return rows.filter((row) => active.every((key) => { const v = filterValue(row, key); return v !== "" && filters[key]!.includes(v); }));
}

/** Option lists for the four filter dropdowns — built only from the rows passed in (the caller's scoped dataset). */
export function reportFilterOptions(rows: readonly ReportFilterable[]): ReportFilterOptions {
  const collect = (key: ReportFilterKey, label: (row: ReportFilterable) => string | null) => {
    const seen = new Map<string, string>();
    for (const row of rows) {
      const value = filterValue(row, key), text = label(row);
      if (value && text && !seen.has(value)) seen.set(value, text);
    }
    return [...seen.entries()].map(([value, text]) => ({ value, label: text })).sort((a, b) => a.label.localeCompare(b.label) || a.value.localeCompare(b.value));
  };
  return {
    party: collect("party", (r) => r.party),
    status: collect("status", (r) => dealerStatusLabel(r.status)),
    state: collect("state", (r) => r.state),
    territory: collect("territory", (r) => r.territory),
    officer: collect("officer", (r) => r.salesOfficer),
    billing: BILLING_FILTER_OPTIONS,
    authBy: AUTH_FILTER_OPTIONS,
  };
}

/* ------------------------------ Payment Aging filter (on the already-derived Days value) ------------------------------ */

export type PaymentAgingOperator = "lt" | "gt" | "eq" | "between";
export const PAYMENT_AGING_OPERATORS: readonly PaymentAgingOperator[] = ["lt", "gt", "eq", "between"];
export type PaymentAgingFilter =
  | { operator: "lt" | "gt" | "eq"; value: number }
  | { operator: "between"; from: number; to: number };

const MAX_AGING_DAYS = 100_000;
/** A whole, non-negative number of days from text. Empty / non-numeric / negative / fractional / absurd input → null. */
export function parseAgingDays(text: string | null | undefined): number | null {
  const t = (text ?? "").trim();
  if (!/^\d{1,6}$/.test(t)) return null;
  const n = Number(t);
  return n <= MAX_AGING_DAYS ? n : null;
}

/** The raw text the filter form holds before Apply. */
export interface PaymentAgingDraft { operator: PaymentAgingOperator; value: string; from: string; to: string }

/** Validate the form text. Returns the filter, or the message to show next to the form. */
export function buildPaymentAging(draft: PaymentAgingDraft): { filter: PaymentAgingFilter } | { error: string } {
  if (draft.operator === "between") {
    const from = parseAgingDays(draft.from), to = parseAgingDays(draft.to);
    if (from === null || to === null) return { error: "Enter whole numbers (0 or more) for From and To." };
    if (from > to) return { error: "From must be less than or equal to To." };
    return { filter: { operator: "between", from, to } };
  }
  const value = parseAgingDays(draft.value);
  if (value === null) return { error: "Enter a whole number of days (0 or more)." };
  return { filter: { operator: draft.operator, value } };
}

/** NUMERIC comparison on Days. A dealer without a payment (days = null) never matches — it is not treated as 0. */
export function matchesPaymentAging(days: number | null, filter: PaymentAgingFilter | null | undefined): boolean {
  if (!filter) return true;
  if (days === null || !Number.isFinite(days)) return false;
  switch (filter.operator) {
    case "lt": return days < filter.value;
    case "gt": return days > filter.value;
    case "eq": return days === filter.value;
    case "between": return days >= filter.from && days <= filter.to;
  }
}

export function applyPaymentAging<T extends { days: number | null }>(rows: readonly T[], filter: PaymentAgingFilter | null | undefined): T[] {
  return filter ? rows.filter((row) => matchesPaymentAging(row.days, filter)) : [...rows];
}

/** Short text for the header indicator: "< 45", "> 45", "= 45", "30–60". */
export function paymentAgingLabel(filter: PaymentAgingFilter): string {
  return filter.operator === "between" ? `${filter.from}–${filter.to}` : `${{ lt: "<", gt: ">", eq: "=" }[filter.operator]} ${filter.value}`;
}

/** Write the filter as query parameters (nothing for null). Same names the server parses. */
export function paymentAgingToParams(filter: PaymentAgingFilter | null, query: URLSearchParams): void {
  if (!filter) return;
  query.set("paymentAgingOperator", filter.operator);
  if (filter.operator === "between") { query.set("paymentAgingFrom", String(filter.from)); query.set("paymentAgingTo", String(filter.to)); }
  else query.set("paymentAgingValue", String(filter.value));
}

/** Read it back. Missing or invalid parameters yield null (no filter) — the same validation as the form. */
export function parsePaymentAging(sp: URLSearchParams): PaymentAgingFilter | null {
  const operator = sp.get("paymentAgingOperator") as PaymentAgingOperator | null;
  if (!operator || !PAYMENT_AGING_OPERATORS.includes(operator)) return null;
  const built = buildPaymentAging({ operator, value: sp.get("paymentAgingValue") ?? "", from: sp.get("paymentAgingFrom") ?? "", to: sp.get("paymentAgingTo") ?? "" });
  return "filter" in built ? built.filter : null;
}

/* ------------------------------ Days summary panel (quick filter) ------------------------------ */

export type DayBucketKey = "0-30" | "31-44" | "45-60" | "61-90" | "91+";
/** The summary panel's day ranges, in display order. Inclusive bounds on the report's own Days; `max: null` = open-ended. */
export const DAY_BUCKETS: readonly { key: DayBucketKey; label: string; min: number; max: number | null }[] = [
  { key: "0-30", label: "30 Days or Less", min: 0, max: 30 },
  { key: "31-44", label: "31–44 Days", min: 31, max: 44 },
  { key: "45-60", label: "45–60 Days", min: 45, max: 60 },
  { key: "61-90", label: "61–90 Days", min: 61, max: 90 },
  { key: "91+", label: "90+ Days", min: 91, max: null },
];
export const DAY_BUCKET_KEYS: readonly string[] = DAY_BUCKETS.map((b) => b.key);
export const parseDayBucket = (value: string | null | undefined): DayBucketKey | null => (value && DAY_BUCKET_KEYS.includes(value) ? (value as DayBucketKey) : null);
/** The bucket a Days value falls in. Missing Days (no payment date) belongs to NO bucket — it is never treated as 0. */
export function dayBucketOf(days: number | null | undefined): DayBucketKey | null {
  if (days === null || days === undefined || !Number.isFinite(days) || days < 0) return null;
  return DAY_BUCKETS.find((b) => days >= b.min && (b.max === null || days <= b.max))?.key ?? null;
}
export interface DaySummary { total: number; buckets: Record<DayBucketKey, number> }
/** Counts over the rows passed in (one row per dealer): `total` = every row, each bucket = rows whose Days fall in it. */
export function summarizeDays(rows: readonly { dealerId: string; days: number | null }[]): DaySummary {
  const buckets: Record<DayBucketKey, number> = { "0-30": 0, "31-44": 0, "45-60": 0, "61-90": 0, "91+": 0 };
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.dealerId)) continue; // each unique dealer id once
    seen.add(row.dealerId);
    const key = dayBucketOf(row.days);
    if (key) buckets[key]++;
  }
  return { total: seen.size, buckets };
}
export function applyDayBucket<T extends { days: number | null }>(rows: readonly T[], bucket: DayBucketKey | null | undefined): T[] {
  return bucket ? rows.filter((r) => dayBucketOf(r.days) === bucket) : [...rows];
}
/** The same range expressed as the Days column's own filter (the quick filter and the column filter are one control). */
export function dayBucketAsAging(bucket: DayBucketKey): PaymentAgingFilter {
  const b = DAY_BUCKETS.find((x) => x.key === bucket)!;
  return b.max === null ? { operator: "gt", value: b.min - 1 } : { operator: "between", from: b.min, to: b.max };
}
/** The bucket a Days column filter is exactly equal to, if any. */
export function bucketOfAging(filter: PaymentAgingFilter | null): DayBucketKey | null {
  if (!filter) return null;
  return DAY_BUCKETS.find((b) => { const a = dayBucketAsAging(b.key); return a.operator === filter.operator && JSON.stringify(a) === JSON.stringify(filter); })?.key ?? null;
}

/* ------------------------------ cascading (dependent) filters ------------------------------ */

/**
 * Parent → child order used to resolve conflicts: State, then Territory, then Sales Officer, then Status, then Party. A selected value is
 * judged only against the selections EARLIER in this order, so changing a parent (e.g. State) clears the children that no
 * longer fit, while a child never knocks out its parent.
 */
export const CASCADE_ORDER: readonly ReportFilterKey[] = ["state", "territory", "officer", "status", "party"];

/**
 * Remove selected values that conflict with the (earlier) selections — e.g. State UP → MP clears Territory LUCKNOW. A value is
 * dropped only when it EXISTS in the caller's authorized rows yet no row matches it together with the earlier selections.
 * A value unknown to the authorized rows is deliberately KEPT (it matches nothing → an empty result), so a manipulated
 * parameter can neither widen the result nor be silently turned into "no filter".
 */
export function pruneReportFilters(rows: readonly ReportFilterable[], filters: ReportFilters): ReportFilters {
  const kept: ReportFilters = {};
  for (const key of CASCADE_ORDER) {
    const selected = filters[key] ?? [];
    if (selected.length === 0) continue;
    const known = new Set(rows.map((row) => filterValue(row, key)));
    const compatible = new Set(applyReportFilters(rows, kept).map((row) => filterValue(row, key)));
    const values = selected.filter((value) => !known.has(value) || compatible.has(value));
    if (values.length > 0) kept[key] = values;
  }
  if ((filters.authBy?.length ?? 0) > 0) kept.authBy = filters.authBy;
  if ((filters.billing?.length ?? 0) > 0) kept.billing = filters.billing; // not part of the master-data cascade; an unknown value simply matches nothing
  return kept;
}

/** The selections in `requested` that `applied` left out (the server's pruned copy), in column order. */
export function droppedReportFilters(requested: ReportFilters, applied: ReportFilters): { key: ReportFilterKey; value: string }[] {
  return REPORT_FILTER_KEYS.flatMap((key) => (requested[key] ?? []).filter((value) => !(applied[key] ?? []).includes(value)).map((value) => ({ key, value })));
}

/**
 * Option lists for the four dropdowns, each derived from the authorized rows that match every OTHER active filter (its own
 * column is not constrained, so more values can still be added — OR within a column). Nothing is hard-coded; with no active
 * filter this equals `reportFilterOptions(rows)`. Search text and Payment Aging do not shape the options.
 */
export function cascadedFilterOptions(rows: readonly ReportFilterable[], filters: ReportFilters): ReportFilterOptions {
  const out = {} as ReportFilterOptions;
  for (const key of REPORT_FILTER_KEYS) {
    const { [key]: _own, ...others } = filters; // eslint-disable-line @typescript-eslint/no-unused-vars
    out[key] = reportFilterOptions(applyReportFilters(rows, others))[key];
  }
  return out;
}

/** Typing delays before a search / Days value is applied automatically (column-filter ticks apply immediately). */
export const SEARCH_APPLY_DELAY_MS = 350;
export const AGING_APPLY_DELAY_MS = 400;

/**
 * A column-filter tick / untick applies immediately: the COMPLETE latest selection becomes the filter, and a real change always returns
 * to page 1. When nothing really changed (same selections, in any order) the state is returned untouched — no needless request.
 */
export function changeFilterStep(state: { filters: ReportFilters; page: number }, next: ReportFilters): { filters: ReportFilters; page: number; changed: boolean } {
  if (sameReportFilters(state.filters, next)) return { filters: state.filters, page: state.page, changed: false };
  return { filters: next, page: 1, changed: true };
}

/**
 * What the Days (Payment Aging) editor should do with its current text: nothing while it is still empty/incomplete, show the message
 * while it is filled in but wrong (e.g. "abc", "-3", From > To), and apply once it is a valid number or range.
 */
export function agingAutoApply(draft: PaymentAgingDraft): { kind: "incomplete" } | { kind: "invalid"; error: string } | { kind: "ready"; filter: PaymentAgingFilter } {
  const fields = draft.operator === "between" ? [draft.from, draft.to] : [draft.value];
  const blank = fields.filter((field) => field.trim() === "").length;
  // Nothing typed yet, or only one end of a range typed so far (and that end is a number): still incomplete — no message, no request.
  if (blank === fields.length || (blank > 0 && fields.every((field) => field.trim() === "" || parseAgingDays(field) !== null))) return { kind: "incomplete" };
  const built = buildPaymentAging(draft);
  return "error" in built ? { kind: "invalid", error: built.error } : { kind: "ready", filter: built.filter };
}

/** Same selections? (order-insensitive per column; an empty column equals a missing one) */
export function sameReportFilters(a: ReportFilters, b: ReportFilters): boolean {
  return REPORT_FILTER_KEYS.every((key) => {
    const x = [...(a[key] ?? [])].sort(), y = [...(b[key] ?? [])].sort();
    return x.length === y.length && x.every((value, i) => value === y[i]);
  });
}

/* ------------------------------ "Last Update" indicator ------------------------------ */

/**
 * "Last Update" = when the payments were last brought up to date: the newest of the last successful Day Book Excel upload and the last successful Tally
 * Daybook sync (see loadLastDayBookUpdate). Uploads are read from the EXISTING records (nothing new is stored): the audit entry the monthly Day Book commit
 * writes only AFTER it succeeds (it also covers an identical re-upload), and the Last Payment import history (monthly + Historical Day Book).
 * The audit entry's identity is fixed here so the loader and the Day Book commit cannot drift apart (a test pins it).
 */
export const DAYBOOK_UPLOAD_AUDIT_ENTITY = "recoveryPlan";
export const DAYBOOK_UPLOAD_AUDIT_PREFIX = "Day Book upload for ";

/** An instant → "DD/MM/YYYY, 3:45 pm" in India time (the app's shared rule, whatever the browser's zone). Null / unreadable → null. */
export function formatLastUpdate(at: string | null | undefined): string | null {
  const text = formatDateTimeDMY(at);
  return text === "—" ? null : text;
}

/* ------------------------------ Excel export (same columns, same order, same display values as the table) ------------------------------ */

export const NO_EXPORT_DATA_MESSAGE = "No data available to export for the selected filters.";

export const EXPORT_COLUMNS: readonly { key: string; label: string; format: "text" | "number" | "currency" | "date" }[] = [
  { key: "party", label: "Party", format: "text" },
  { key: "status", label: "Status", format: "text" },
  { key: "state", label: "State", format: "text" },
  { key: "territory", label: "Territory", format: "text" },
  { key: "salesOfficer", label: "Sales Officer", format: "text" },
  { key: "lastPaymentDate", label: "Last Payment Date", format: "date" },
  { key: "amount", label: "Amount", format: "currency" },
  { key: "days", label: "Days", format: "number" },
  { key: "billingStatus", label: "Billing Status", format: "text" },
];

/** Report rows → export rows using the ALREADY-CALCULATED values (nothing is recomputed). Missing values are blank cells. */
export function toExportRows(rows: readonly LastPaymentReportRow[]): ({ id: string } & Record<string, string | number>)[] {
  return rows.map((r) => ({
    id: r.dealerId,
    party: r.party,
    status: dealerStatusLabel(r.status), // display label: Active / Pending / Defaulter …
    state: r.state ?? "",
    territory: r.territory ?? "",
    salesOfficer: r.salesOfficer ?? "",
    lastPaymentDate: r.lastPaymentDate ?? "", // an Excel DATE cell (ISO in the payload; the column format shows DD/MM/YYYY)
    amount: r.amount ?? "",
    days: r.days ?? "",
    billingStatus: BILLING_STATUS_LABEL[r.billingStatus],
  }));
}

export interface LastPaymentReportParams {
  search: string;
  sort: DaysSort;
  page: number;
  pageSize: number;
  filters: ReportFilters;
  /** Payment Aging (Days) filter, or null. Applied after the scoped dealers' Days are derived; never widens scope. */
  paymentAging: PaymentAgingFilter | null;
  /** The summary panel's selected day range (quick filter), or null. Applied AFTER the summary counts are taken. */
  dayBucket: DayBucketKey | null;
}

/**
 * The ONLY inputs the report accepts. Anything else in the query string (officer ids, scope flags, …) is ignored, so
 * a user can never widen their scope through parameters — scope is applied server-side from the session.
 */
export function parseLastPaymentReportParams(sp: URLSearchParams): LastPaymentReportParams {
  const sort = sp.get("sort") === "days_asc" ? "days_asc" : DEFAULT_DAYS_SORT;
  const page = Math.max(1, Math.floor(Number(sp.get("page") ?? 1)) || 1);
  const rawSize = Math.floor(Number(sp.get("pageSize") ?? REPORT_DEFAULT_PAGE_SIZE)) || REPORT_DEFAULT_PAGE_SIZE;
  // Filters are repeated parameters (?state=CG&state=MP). They can only NARROW the caller's scoped rows.
  const filters: ReportFilters = {};
  for (const key of REPORT_FILTER_KEYS) {
    const values = [...new Set(sp.getAll(key).map((v) => v.trim()).filter(Boolean))].slice(0, 500);
    if (values.length) filters[key] = values;
  }
  return { search: (sp.get("search") ?? "").trim().slice(0, 100), sort, page, pageSize: Math.min(200, Math.max(1, rawSize)), filters, paymentAging: parsePaymentAging(sp), dayBucket: parseDayBucket(sp.get("bucket")) };
}
