import { z } from "zod";
import { AuthError } from "next-auth";
import { auth, signIn } from "@/auth";
import { ApiError, handle, ok } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { assertTestingWorkspace, testAsChoices } from "@/features/testing/access.server";

/** Who can be tested as. Only a session that belongs to the workspace owner exists on the testing site. */
export async function GET() {
  return handle(async () => {
    await assertTestingWorkspace();
    if (!(await auth())?.user) throw new ApiError(401, "Not authenticated");
    return ok({ people: await testAsChoices() });
  });
}

/** Switches the session to a dummy account, or back to the owner (userId null). */
export async function POST(req: Request) {
  return handle(async () => {
    await assertTestingWorkspace();
    sameOrigin(req);
    const { userId } = z.object({ userId: z.string().min(1).nullable() }).parse(await req.json());
    try {
      await signIn("testing", { userId: userId ?? "", redirect: false });
    } catch (error) {
      if (error instanceof AuthError) throw new ApiError(403, "That account cannot be used for testing.");
      throw error;
    }
    return ok({ ok: true });
  });
}
