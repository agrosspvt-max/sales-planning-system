import "server-only";
import { ApiError, type AuthContext } from "@/lib/http";
import { indiaDay } from "./billwise";
import { assertTallyPermission, status } from "./service.server";
import { salesRangeStatus, salesStatus } from "./sales.server";
import { daybookRangeStatus } from "./daybook.server";
import { dealerAuditStatus } from "./dealer-audit.server";
import { missingProductsStatus } from "./missing-products.server";
import { daybookSyncEnabled, dealerAuditEnabled, salesSyncEnabled } from "./rollout";
import { summaryDealerRows } from "./daybook-status";
import {
  agingIssues, daybookIssues, missingIssues, noPlanMonths, salesIssues,
  type IssueSource, type IssueSourceStatus, type NoPlanMonth, type TallyIssue, type TallyIssues,
} from "./tally-tabs";

const FIRST_MONTH = "2026-04";
const lastMonth = () => {
  const current = indiaDay().slice(0, 7);
  return current < "2027-03" ? current : "2027-03";
};
/** A switched-off feature (404/503 from its own gate) is "disabled", anything else is "could not load". */
const failure = (error: unknown): IssueSourceStatus =>
  error instanceof ApiError && (error.status === 404 || error.status === 503)
    ? { state: "disabled" }
    : { state: "error", message: error instanceof Error ? error.message : "Could not load results" };

/**
 * Tally Connection → Issues: reads the same statuses the Aging, Sales, Daybook and Missing Records tabs show
 * and keeps only what needs investigation. Read-only; each source keeps its own permission and feature checks.
 */
export async function tallyIssues(ctx: AuthContext): Promise<TallyIssues> {
  assertTallyPermission(ctx);
  const sources = {} as Record<IssueSource, IssueSourceStatus>;
  const items: TallyIssue[] = [];
  let noPlan: NoPlanMonth[] = [];
  const to = lastMonth();

  try {
    const s = await status();
    if (!s.configured || !("enabled" in s) || !s.enabled) sources.aging = { state: "not_configured" };
    else {
      const job = s.job as { id: string; status: string; summary?: { held?: { name: string; reason: string }[] } | null } | null;
      items.push(...agingIssues({ ...s, job }, daybookSyncEnabled()));
      sources.aging = { state: job?.status === "FAILED" ? "failed" : s.lastPublishedAt ? "ok" : "empty" };
    }
  } catch (error) {
    sources.aging = failure(error);
  }

  if (!salesSyncEnabled()) sources.sales = { state: "disabled" };
  else
    try {
      const range = await salesRangeStatus(ctx, FIRST_MONTH, to);
      if (!range.configured) sources.sales = { state: "not_configured" };
      else {
        const months = [];
        for (const m of range.months)
          months.push(m.job ? { monthKey: m.monthKey, job: (await salesStatus(ctx, m.monthKey)).job ?? null } : { monthKey: m.monthKey, job: null });
        items.push(...salesIssues(months as Parameters<typeof salesIssues>[0]));
        sources.sales = { state: range.months.some((m) => m.observedAt) ? "ok" : "empty" };
      }
    } catch (error) {
      sources.sales = failure(error);
    }

  if (!daybookSyncEnabled()) sources.daybook = { state: "disabled" };
  else
    try {
      const range = await daybookRangeStatus(ctx, FIRST_MONTH, to);
      if (!range.configured) sources.daybook = { state: "not_configured" };
      else {
        items.push(...daybookIssues(range.months as Parameters<typeof daybookIssues>[0], summaryDealerRows));
        noPlan = noPlanMonths(range.months as Parameters<typeof noPlanMonths>[0]);
        sources.daybook = { state: range.months.some((m) => m.published) ? "ok" : "empty" };
      }
    } catch (error) {
      sources.daybook = failure(error);
    }

  let dealers: { failed?: boolean; unmatched?: number } | null = null;
  if (!dealerAuditEnabled()) sources.dealers = { state: "disabled" };
  else
    try {
      const audit = await dealerAuditStatus(ctx);
      if (!audit.configured) sources.dealers = { state: "not_configured" };
      else {
        dealers = { failed: audit.failed, unmatched: audit.summary?.unmatched.length ?? 0 };
        sources.dealers = { state: audit.summary ? "ok" : audit.failed ? "failed" : "empty" };
      }
    } catch (error) {
      sources.dealers = failure(error);
    }

  let products: number | null = null;
  if (!salesSyncEnabled()) sources.products = { state: "disabled" };
  else
    try {
      const missing = await missingProductsStatus(ctx);
      if (!missing.configured) sources.products = { state: "not_configured" };
      else {
        products = missing.products.length;
        sources.products = { state: missing.months.length ? "ok" : "empty" };
      }
    } catch (error) {
      sources.products = failure(error);
    }

  items.push(...missingIssues(dealers, products));
  return { sources, items, noPlan };
}
