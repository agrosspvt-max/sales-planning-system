import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { sendPlanningTasks } from "@/features/planning-tasks/service.server";

export async function POST(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await sendPlanningTasks(auth, await req.json().catch(() => ({}))));
  });
}
