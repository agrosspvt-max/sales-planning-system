import { z } from "zod";
import { auth } from "@/auth";
import { ApiError, handle, ok } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { assertTestingWorkspace, OWNER_ID } from "@/features/testing/access.server";
import { TROUBLES } from "@/features/testing/company/connector.server";
import { correctInTally, runNextStep, setAutomatic, setOffice, simulateDaily, simulateScenario, simulateTally, startGeneration, workspaceStatus } from "@/features/testing/workspace.server";

export const dynamic = "force-dynamic";
/** One build step or one simulation per request. */
export const maxDuration = 300;

const request = z.string().uuid();
const input = z.discriminatedUnion("action", [
  z.object({ action: z.literal("reset"), kind: z.enum(["DEFAULT", "FRESH"]), confirm: z.literal("RESET").optional() }),
  z.object({ action: z.literal("step"), step: z.number().int().min(0).max(500) }),
  z.object({ action: z.literal("daily"), officerIds: z.array(z.string().max(20)).max(20).nullable() }),
  z.object({ action: z.literal("tally"), count: z.number().int().min(1).max(60), request }),
  z.object({ action: z.literal("scenario"), scenario: z.enum(["RETURNS", "CHANGES", "RENAMED", "NEW_LEDGER", "WRONG_PRODUCT", "MISMATCH", "UNCLEAR_RECEIPT"]), request }),
  z.object({ action: z.literal("correct"), id: z.string().max(80), request }),
  z.object({ action: z.literal("office"), condition: z.enum(TROUBLES) }),
  z.object({ action: z.literal("automatic"), on: z.boolean() }),
]);

/** These change the dummy company itself, so they need the owner's own account, not one being tested as. */
async function assertOwner() {
  await assertTestingWorkspace();
  const session = await auth();
  if (!session?.user) throw new ApiError(401, "Not authenticated");
  if (session.user.id !== OWNER_ID) throw new ApiError(403, "Choose Super Admin in Test as first.");
}

export async function GET() {
  return handle(async () => { await assertOwner(); return ok(await workspaceStatus()); });
}
export async function POST(req: Request) {
  return handle(async () => {
    await assertOwner();
    sameOrigin(req);
    const body = input.parse(await req.json());
    switch (body.action) {
      case "reset": return ok(await startGeneration(body.kind, body.confirm === "RESET"));
      case "step": return ok(await runNextStep(body.step));
      case "daily": return ok(await simulateDaily(body.officerIds));
      case "tally": return ok(await simulateTally(body.count, body.request));
      case "scenario": return ok(await simulateScenario(body.scenario, body.request));
      case "correct": return ok(await correctInTally(body.id, body.request));
      case "office": return ok(await setOffice(body.condition));
      case "automatic": await setAutomatic(body.on); return ok({ ok: true });
    }
  });
}
