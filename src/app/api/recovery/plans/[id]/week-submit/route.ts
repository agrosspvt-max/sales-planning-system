import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { submitRecoveryWeek } from "@/features/recovery/service.server";

/** Week View Submit: the Sales Officer marks one business week's plan as filled (a tick; no approval). */
export async function POST(req: NextRequest, ctx: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { id } = await ctx.params;
    return ok(await submitRecoveryWeek(auth, id, await req.json()));
  });
}
