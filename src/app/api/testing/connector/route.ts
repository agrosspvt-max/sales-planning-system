import { timingSafeEqual } from "node:crypto";
import { workspaceSession } from "@/auth";
import { ApiError, handle, ok } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { connectorTurn } from "@/features/testing/workspace.server";
import { assertTestingWorkspace } from "@/features/testing/access.server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** The simulated office connector's turn, asked for by every open page of the testing site. */
export async function POST(req: Request) {
  return handle(async () => {
    await assertTestingWorkspace();
    sameOrigin(req);
    if (!(await workspaceSession())?.user) throw new ApiError(401, "Not authenticated");
    return ok(await connectorTurn());
  });
}
/** The same for an outside timer, with the testing site's own CRON_SECRET, so the figures go on while nobody looks. */
export async function GET(req: Request) {
  return handle(async () => {
    await assertTestingWorkspace();
    const secret = process.env.CRON_SECRET, given = Buffer.from(req.headers.get("authorization") ?? ""), wanted = Buffer.from(`Bearer ${secret ?? ""}`);
    if (!secret || given.length !== wanted.length || !timingSafeEqual(given, wanted)) throw new ApiError(401, "Unauthorized");
    return ok(await connectorTurn());
  });
}
