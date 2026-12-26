import { z } from "zod";
import { AuthError } from "next-auth";
import { signIn, workspaceSession } from "@/auth";
import { ApiError, handle, ok } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { isBuilding } from "@/features/testing/building.server";
import { assertTestingWorkspace, noteSwitch, OWNER_ID, testAsChoices } from "@/features/testing/access.server";

/** Who can be tested as. Only a session that belongs to the workspace owner exists on the testing site. */
export async function GET() {
  return handle(async () => {
    await assertTestingWorkspace();
    if (!(await workspaceSession())?.user) throw new ApiError(401, "Not authenticated");
    return ok({ people: await testAsChoices() });
  });
}

/** Switches the session to a dummy account, or back to the owner (userId null). */
export async function POST(req: Request) {
  return handle(async () => {
    await assertTestingWorkspace();
    sameOrigin(req);
    if (await isBuilding()) throw new ApiError(423, "The dummy company is still being built.");
    const before = (await workspaceSession())?.user?.id ?? null;
    const { userId } = z.object({ userId: z.string().min(1).nullable() }).parse(await req.json());
    try {
      await signIn("testing", { userId: userId ?? "", redirect: false });
    } catch (error) {
      if (error instanceof AuthError) throw new ApiError(403, "That account cannot be used for testing.");
      throw error;
    }
    if (before) await noteSwitch(before, userId ?? OWNER_ID);
    return ok({ ok: true });
  });
}
