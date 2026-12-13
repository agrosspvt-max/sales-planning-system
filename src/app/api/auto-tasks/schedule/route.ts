import { handle, ok, requireAuth } from "@/lib/http";
import { getPlanningSchedule, savePlanningSchedule } from "@/features/planning-tasks/service.server";

export async function GET() {
  return handle(async () => ok(await getPlanningSchedule(await requireAuth())));
}

export async function PUT(req: Request) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await savePlanningSchedule(auth, await req.json().catch(() => null)));
  });
}
