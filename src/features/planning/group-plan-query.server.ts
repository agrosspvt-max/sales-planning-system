import "server-only";
import { ALL_BUCKETS, type GroupPlanFilter, type StatusBucket } from "./group-plan.server";

/** Shared parsing keeps the main territory report and dealer bills on identical filters. */
export function readGroupPlanFilter(q: URLSearchParams): GroupPlanFilter {
  const rawView = q.get("view") ?? "total";
  return {
    dealerSummary: q.get("dealerSummary") === "true",
    dealerPlan: q.get("dealerPlan") === "true",
    productView: q.get("productView") === "plan" ? "plan" : undefined,
    planDealerId: q.get("planDealerId")?.trim() || undefined,
    stateIds: q.get("states")?.split(",").map(s => s.trim()).filter(Boolean),
    financialYear: q.get("financialYear") ? Number(q.get("financialYear")) : undefined,
    calendarFrom: q.get("calendarFrom") ?? undefined,
    calendarTo: q.get("calendarTo") ?? undefined,
    buckets: (q.get("buckets") ?? "approved")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is StatusBucket => (ALL_BUCKETS as string[]).includes(s)),
    includeUnplanned: q.get("unplanned") === "true",
    view: rawView === "month" || rawView === "range" ? rawView : "total",
    monthIds: (q.get("months") ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
    officerId: q.get("officerId")?.trim() || undefined,
    seasonMetrics: q.get("seasonMetrics") === "filters" ? "filters" : "approved",
    fromMonthId: q.get("fromMonth") ?? undefined,
    toMonthId: q.get("toMonth") ?? undefined,
    groupBy: q.get("groupBy") === "dealer" ? "dealer" : undefined,
  };
}
