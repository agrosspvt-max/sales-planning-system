import { handle, ok, requireAuth } from "@/lib/http";
import { groupReportOptions } from "@/features/planning/group-report.server";
export async function GET(_req: Request, ctx: { params: Promise<{ groupId: string }> }) {
  return handle(async () => ok(await groupReportOptions(await requireAuth(), (await ctx.params).groupId)));
}
