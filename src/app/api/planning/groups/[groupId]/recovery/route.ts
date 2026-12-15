export const maxDuration = 60;
import { type NextRequest } from "next/server";
import { handle, ok, requireAuth, ApiError } from "@/lib/http";
import { getGroupRecoveryReport } from "@/features/planning/group-recovery-report.server";
import { ALL_BUCKETS, type StatusBucket } from "@/features/planning/group-plan.server";

/** Read-only Territory Recovery for one month or the selected season. */
export async function GET(req: NextRequest, ctx: { params: Promise<{ groupId: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { groupId } = await ctx.params;
    const q = req.nextUrl.searchParams;
    const seasonId = q.get("seasonId");
    if (!seasonId) throw new ApiError(422, "seasonId is required");
    const seasonMonthId = q.get("month") ?? "";
    const buckets = (q.get("buckets") ?? "approved")
      .split(",")
      .map((s) => s.trim())
      .filter((s): s is StatusBucket => (ALL_BUCKETS as string[]).includes(s));
    const officerId = q.get("officerId")?.trim() || undefined;
    const range = q.has("calendarFrom") || q.has("calendarTo")
      ? { from: q.get("calendarFrom") ?? "", to: q.get("calendarTo") ?? "" }
      : undefined;
    return ok(await getGroupRecoveryReport(
      auth, groupId, seasonId, seasonMonthId, buckets, officerId, q.get("unplanned") === "true",
      (q.get("states") ?? "").split(",").filter(Boolean),
      q.get("financialYear") ? Number(q.get("financialYear")) : undefined,
      range,
      { wholeSeason: q.get("wholeSeason") === "true", weekly: q.get("weekly") === "true", payments: q.get("payments") === "true" },
    ));
  });
}
