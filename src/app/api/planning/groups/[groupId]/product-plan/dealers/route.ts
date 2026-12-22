export const maxDuration = 120;
import { type NextRequest } from "next/server";
import { handle, ok, requireAuth, ApiError } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getGroupReport } from "@/features/planning/group-report.server";
import { readGroupPlanFilter } from "@/features/planning/group-plan-query.server";
import { readProductPlanDetail } from "@/features/planning/product-plan-detail";
import type { DealerProductFinancialRow } from "@/features/planning/group-dealer-summary";

/**
 * One product's dealer breakdown for the Territory Product Plan drawer. Takes the same query as
 * ../route.ts (states, period, buckets, unplanned, officer, season metrics) plus productId, and goes
 * through the same report, so permissions, officer scope and every figure rule match the table.
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ groupId: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { groupId } = await ctx.params;
    const q = req.nextUrl.searchParams;
    const seasonId = q.get("seasonId");
    if (!seasonId) throw new ApiError(422, "seasonId is required");
    const { productId } = readProductPlanDetail(q);
    if (!productId) throw new ApiError(422, "productId is required");

    const filter = readGroupPlanFilter(q);
    if (filter.dealerSummary || filter.dealerPlan || filter.groupBy === "dealer" || filter.productView === "plan")
      throw new ApiError(422, "Dealer details are available for the Product View only");
    if (!isAdministrativeRole(auth.role)) filter.seasonMetrics = "approved";
    const report = await getGroupReport(auth, groupId, seasonId, { ...filter, detail: "dealers", productId });
    const rows: DealerProductFinancialRow[] = report.creditDealerProducts ?? [];
    return ok({ productId, rows });
  });
}
