import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { cancelOpenTask } from "@/features/planning-tasks/manual-tasks.server";

/** Cancel one open Manual or Planning task, with a reason. Billing tasks are refused. */
export async function POST(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await cancelOpenTask(auth, await req.json().catch(() => ({}))));
  });
}
