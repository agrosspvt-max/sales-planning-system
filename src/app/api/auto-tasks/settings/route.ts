import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { savePlanningTaskSettings } from "@/features/planning-tasks/service.server";

export async function PUT(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await savePlanningTaskSettings(auth, await req.json().catch(() => ({}))));
  });
}
