export const maxDuration = 120;
import { type NextRequest } from "next/server";
import { handle, ok, requireAuth, ApiError } from "@/lib/http";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { getGroupReport } from "@/features/planning/group-report.server";

import { encodeGroupReport } from "@/features/planning/group-report-transport";
import { readGroupPlanFilter } from "@/features/planning/group-plan-query.server";
import { readProductPlanDetail } from "@/features/planning/product-plan-detail";

/**
 * Read-only Territory (Group) Product Plan aggregated across every officer's plans for a season.
 * Query params:
 *   seasonId (required)
 *   buckets  = comma list of approved|submitted|draft (default "approved")
 *   view     = total | month | range (default total)
 *   months   = comma list of season-month ids (for view=month|range)
 *   detail   = summary → Product View table only (no per-product dealer rows; see ./dealers for those)
 */
export async function GET(req: NextRequest, ctx: { params: Promise<{ groupId: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { groupId } = await ctx.params;
    const q = req.nextUrl.searchParams;
    const seasonId = q.get("seasonId");
    if (!seasonId) throw new ApiError(422, "seasonId is required");

    const filter = readGroupPlanFilter(q);
    // Season Metrics is admin-only: Regional Managers and Sales Officers always get the Approved Baseline.
    if (!isAdministrativeRole(auth.role)) filter.seasonMetrics = "approved";
    if (readProductPlanDetail(q).detail === "summary") filter.detail = "summary";
    return ok(encodeGroupReport(await getGroupReport(auth, groupId, seasonId, filter)));
  });
}
