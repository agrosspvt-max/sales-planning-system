/**
 * Data & Integrations → Tally Connection: the six tabs, the address-bar state that remembers them, and the
 * pure rules that turn the existing sync statuses into Overview rows and Issues. No data is read here.
 */
import { NO_RECOVERY_PLAN, type DaybookSummary } from "./daybook-status";

export const TALLY_TABS = ["overview", "sales", "daybook", "aging", "missing", "issues"] as const;
export type TallyTab = (typeof TALLY_TABS)[number];
export type MissingTab = "dealers" | "products";

/** Everything the page keeps in the address bar, so reload and Back return to the same tab, month and record. */
export type TallyView = {
  tab: TallyTab;
  /** Sales month being inspected (YYYY-MM). */
  salesMonth?: string;
  /** Daybook period: one month or a From–To range. */
  daybookFrom?: string;
  daybookTo?: string;
  missing: MissingTab;
  /** A Tally dealer or product to find in Missing Records. */
  dealer?: string;
  product?: string;
  productMonth?: string;
};

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;
const month = (v: string | null) => (v && MONTH.test(v) ? v : undefined);
const text = (v: string | null) => (v && v.trim() ? v.slice(0, 200) : undefined);

export function readTallyView(params: { get(name: string): string | null }): TallyView {
  const tab = params.get("tab");
  const from = month(params.get("dfrom"));
  const to = month(params.get("dto"));
  return {
    tab: (TALLY_TABS as readonly string[]).includes(tab ?? "") ? (tab as TallyTab) : "overview",
    salesMonth: month(params.get("month")),
    daybookFrom: from && to && from <= to ? from : from && !to ? from : undefined,
    daybookTo: from && to && from <= to ? to : from && !to ? from : undefined,
    missing: params.get("missing") === "products" ? "products" : "dealers",
    dealer: text(params.get("dealer")),
    product: text(params.get("product")),
    productMonth: month(params.get("pmonth")),
  };
}

export function tallyViewQuery(view: TallyView): string {
  const p = new URLSearchParams();
  if (view.tab !== "overview") p.set("tab", view.tab);
  if (view.salesMonth) p.set("month", view.salesMonth);
  if (view.daybookFrom) p.set("dfrom", view.daybookFrom);
  if (view.daybookTo && view.daybookTo !== view.daybookFrom) p.set("dto", view.daybookTo);
  if (view.missing !== "dealers") p.set("missing", view.missing);
  if (view.dealer) p.set("dealer", view.dealer);
  if (view.product) p.set("product", view.product);
  if (view.productMonth) p.set("pmonth", view.productMonth);
  const q = p.toString();
  return q ? "?" + q : "";
}

/** Opening a tab with context (a month, a dealer) keeps the rest of the view, so Back returns to the same result. */
export function openTally(view: TallyView, target: Partial<TallyView> & { tab: TallyTab }): TallyView {
  const next = { ...view, ...target };
  if (target.tab !== "missing" && !("dealer" in target)) delete next.dealer;
  if (target.tab !== "missing" && !("product" in target)) delete next.product;
  return next;
}

/* ------------------------------ Status wording ------------------------------ */

/** The office connector counts as online when it called in during the last two minutes (the same rule Sales uses). */
export const CONTACT_FRESH_MS = 120_000;
export type ConnectorState = "loading" | "error" | "disabled_feature" | "not_set_up" | "disabled" | "online" | "stale" | "never";
export function connectorState(
  q: { isLoading?: boolean; error?: unknown; data?: { configured: boolean; enabled?: boolean; lastSeenAt?: string | null } },
  now = Date.now(),
): ConnectorState {
  if (q.error) return (q.error as { status?: number }).status === 503 ? "disabled_feature" : "error";
  if (q.isLoading || !q.data) return "loading";
  if (!q.data.configured) return "not_set_up";
  if (!q.data.enabled) return "disabled";
  if (!q.data.lastSeenAt) return "never";
  return now - Date.parse(q.data.lastSeenAt) <= CONTACT_FRESH_MS ? "online" : "stale";
}

/** One row of Overview / one source of Issues. "empty" = nothing published yet; never shown as "No issues found". */
export type SourceState = "ok" | "empty" | "running" | "failed" | "disabled" | "not_configured" | "error" | "loading";

export const istTime = (value?: string | Date | null) =>
  value ? new Date(value).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", day: "2-digit", month: "2-digit", year: "numeric", hour: "numeric", minute: "2-digit" }) : null;

export const monthName = (key: string) => {
  const [y, m] = key.split("-").map(Number);
  return new Date(Date.UTC(y!, m! - 1, 1)).toLocaleString("en-IN", { month: "long", year: "numeric", timeZone: "UTC" });
};

/** Sales job status → Overview state. */
export function salesState(job?: { status: string } | null, observedAt?: string | null): SourceState {
  if (job?.status === "RUNNING" || job?.status === "QUEUED") return "running";
  if (job?.status === "FAILED") return "failed";
  return observedAt ? "ok" : "empty";
}
export function daybookState(job?: { status: string } | null, published?: unknown): SourceState {
  if (job?.status === "RUNNING" || job?.status === "QUEUED") return "running";
  if (job?.status === "FAILED") return "failed";
  return published ? "ok" : "empty";
}
export function agingState(job?: { status: string } | null, lastPublishedAt?: string | null): SourceState {
  if (job?.status === "RUNNING" || job?.status === "QUEUED") return "running";
  if (job?.status === "FAILED") return "failed";
  return lastPublishedAt ? "ok" : "empty";
}

/* ------------------------------ Issues ------------------------------ */

export type IssueSource = "aging" | "sales" | "daybook" | "dealers" | "products";
export type IssueKind = "failed" | "held" | "ledger_mismatch" | "ambiguous" | "missing" | "review";
export type IssueAction =
  | { kind: "open"; target: Partial<TallyView> & { tab: TallyTab } }
  /** Recovery balance check beside the affected dealer (Aging held balances). */
  | { kind: "diagnostic"; ledgerName: string; jobId?: string };
export type TallyIssue = {
  id: string;
  source: IssueSource;
  kind: IssueKind;
  dealer?: string;
  month?: string;
  reason: string;
  actions: IssueAction[];
};
export type IssueSourceStatus = { state: SourceState; message?: string };
/** One month's dealers who have receipts or credit notes in Tally but no Recovery plan: for information, not an issue. */
export type NoPlanMonth = { month: string; dealers: string[] };
export type TallyIssues = { sources: Record<IssueSource, IssueSourceStatus>; items: TallyIssue[]; noPlan?: NoPlanMonth[] };

export const AGING_REASONS: Record<string, string> = {
  LEDGER_UNAVAILABLE: "Ledger could not be read",
  BILLS_LEDGER_MISMATCH: "Bills and ledger balance differ",
  MULTIPLE_LIVE_LEDGERS_FOR_DEALER: "More than one ledger maps to this dealer",
  NEGATIVE_RECOVERY_BUCKET: "Bill credits need reconciliation before recovery buckets can update",
};
export const agingReason = (code: string) => AGING_REASONS[code] ?? "Needs review";
export const SALES_HELD_REASONS: Record<string, string> = {
  ALIAS_AMBIGUOUS: "Dealer alias matches more than one dealer",
  LEDGER_NOT_VERIFIED: "Dealer ledger was not verified in Tally",
  PRODUCT_NOT_UNIQUELY_MAPPED: "Product name needs mapping",
  PRODUCT_UNIT_CONFLICT: "Product units differ",
  PRODUCT_TOTAL_TOO_LARGE: "Product total needs review",
};

type AgingInput = {
  configured: boolean;
  enabled?: boolean;
  lastError?: string | null;
  job?: { id: string; status: string; summary?: { held?: { name: string; reason: string }[] } | null } | null;
};
export function agingIssues(s: AgingInput, diagnostic: boolean): TallyIssue[] {
  const out: TallyIssue[] = [];
  const open = { kind: "open", target: { tab: "aging" } } as const;
  if (s.job?.status === "FAILED" || (s.lastError && s.lastError !== "SOME_DEALERS_HELD_FOR_REVIEW" && s.job?.status !== "RUNNING"))
    out.push({
      id: "aging:failed", source: "aging", kind: "failed",
      reason: s.lastError === "NO_CURRENT_PLAN_ALIASES"
        ? "No saved aliases were found for dealers in current active plans."
        : "The last Aging update did not complete. Check that Tally and the office connector are running.",
      actions: [open],
    });
  for (const row of s.job?.summary?.held ?? [])
    out.push({
      id: "aging:held:" + row.name, source: "aging",
      kind: row.reason === "BILLS_LEDGER_MISMATCH" ? "ledger_mismatch" : row.reason === "MULTIPLE_LIVE_LEDGERS_FOR_DEALER" ? "ambiguous" : "held",
      dealer: row.name, reason: agingReason(row.reason) + ". Previous balances kept.",
      actions: [...(diagnostic ? [{ kind: "diagnostic", ledgerName: row.name, jobId: s.job?.id } as const] : []), open],
    });
  return out;
}

type SalesMonthInput = { monthKey: string; job?: { status: string; error?: string | null; summary?: { held?: { name: string; reason: string }[] } | null } | null };
export function salesIssues(months: SalesMonthInput[]): TallyIssue[] {
  const out: TallyIssue[] = [];
  for (const m of months) {
    const open = { kind: "open", target: { tab: "sales", salesMonth: m.monthKey } } as const;
    if (m.job?.status === "FAILED")
      out.push({ id: "sales:failed:" + m.monthKey, source: "sales", kind: "failed", month: m.monthKey, reason: "Sales refresh did not complete" + (m.job.error ? ": " + m.job.error : "."), actions: [open] });
    for (const h of m.job?.summary?.held ?? [])
      out.push({
        id: `sales:held:${m.monthKey}:${h.name}`, source: "sales", kind: h.reason === "ALIAS_AMBIGUOUS" ? "ambiguous" : "held",
        dealer: h.name, month: m.monthKey, reason: (SALES_HELD_REASONS[h.reason] ?? h.reason) + ". Previous actuals kept.", actions: [open],
      });
  }
  return out;
}

type DaybookMonthInput = { month: string; job: { status: string; error: string | null; summary: DaybookSummary | null } | null; published: { summary: DaybookSummary } | null };
export function daybookIssues(months: DaybookMonthInput[], dealerRows: (s: DaybookSummary) => { dealerName: string; status: string; candidates?: string[] }[]): TallyIssue[] {
  const out: TallyIssue[] = [];
  for (const m of months) {
    const open = { kind: "open", target: { tab: "daybook", daybookFrom: m.month, daybookTo: m.month } } as const;
    if (m.job?.status === "FAILED")
      out.push({ id: "daybook:failed:" + m.month, source: "daybook", kind: "failed", month: m.month, reason: "Daybook refresh did not complete" + (m.job.error ? " (" + m.job.error + ")" : "") + ". The last published figures are still in use.", actions: [open] });
    const review = m.job?.summary?.review?.length ?? 0;
    if (review)
      out.push({ id: "daybook:review:" + m.month, source: "daybook", kind: "review", month: m.month, reason: `${review} ${review === 1 ? "voucher" : "vouchers"} could not be classified safely.`, actions: [open] });
    const summary = m.published?.summary;
    if (!summary) continue;
    for (const r of summary.recoveryIssues ?? [])
      if (r.issue !== NO_RECOVERY_PLAN)
        out.push({ id: `daybook:plan:${m.month}:${r.dealerName}`, source: "daybook", kind: "ambiguous", dealer: r.dealerName, month: m.month, reason: r.issue, actions: [open] });
    for (const name of summary.heldPrevious ?? [])
      out.push({ id: `daybook:held:${m.month}:${name}`, source: "daybook", kind: "held", dealer: name, month: m.month, reason: "Prior figures kept pending alias review.", actions: [open] });
    for (const row of dealerRows(summary))
      if (row.status === "Needs dealer link" && row.candidates?.length)
        out.push({
          id: `daybook:match:${m.month}:${row.dealerName}`, source: "daybook", kind: "ambiguous", dealer: row.dealerName, month: m.month,
          reason: "Possible matches: " + row.candidates.join(", ") + ". Not counted until a Dealer Alias is confirmed.",
          actions: [{ kind: "open", target: { tab: "missing", missing: "dealers", dealer: row.dealerName } }, open],
        });
  }
  return out;
}

/** The months whose Daybook has dealers without a Recovery plan. Kept apart from the issues, so they are never counted as one. */
export function noPlanMonths(months: Pick<DaybookMonthInput, "month" | "published">[]): NoPlanMonth[] {
  return months.flatMap((m) => {
    const dealers = (m.published?.summary.recoveryIssues ?? []).filter((r) => r.issue === NO_RECOVERY_PLAN).map((r) => r.dealerName);
    return dealers.length ? [{ month: m.month, dealers: dealers.sort((a, b) => a.localeCompare(b)) }] : [];
  });
}

export function missingIssues(dealers: { failed?: boolean; unmatched?: number } | null, products: number | null): TallyIssue[] {
  const out: TallyIssue[] = [];
  if (dealers?.failed)
    out.push({ id: "dealers:failed", source: "dealers", kind: "failed", reason: "The latest dealer scan could not finish. The connector will retry.", actions: [{ kind: "open", target: { tab: "missing", missing: "dealers" } }] });
  if (dealers?.unmatched)
    out.push({ id: "dealers:missing", source: "dealers", kind: "missing", reason: `${dealers.unmatched.toLocaleString("en-IN")} Tally ${dealers.unmatched === 1 ? "dealer has" : "dealers have"} no website match.`, actions: [{ kind: "open", target: { tab: "missing", missing: "dealers" } }] });
  if (products)
    out.push({ id: "products:missing", source: "products", kind: "missing", reason: `${products.toLocaleString("en-IN")} Tally product ${products === 1 ? "entry needs" : "entries need"} a product match.`, actions: [{ kind: "open", target: { tab: "missing", missing: "products" } }] });
  return out;
}

/** What the Issues tab says when the list is empty — never "No issues found" unless every enabled source loaded with data. */
export function issuesEmptyState(sources: Record<IssueSource, IssueSourceStatus>): "none" | "no_data" | "error" | "disabled" {
  const states = Object.values(sources).map((s) => s.state);
  if (states.some((s) => s === "error")) return "error";
  const live = states.filter((s) => s !== "disabled" && s !== "not_configured");
  if (!live.length) return "disabled";
  if (live.every((s) => s === "empty")) return "no_data";
  return "none";
}
