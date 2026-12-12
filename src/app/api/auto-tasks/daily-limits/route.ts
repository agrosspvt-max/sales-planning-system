import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { getDailyLimitsBoard, saveDailyRescheduleLimits } from "@/features/planning-tasks/daily-limits.server";

export async function GET() {
  return handle(async () => ok(await getDailyLimitsBoard(await requireAuth())));
}

export async function PUT(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await saveDailyRescheduleLimits(auth, await req.json().catch(() => ({}))));
  });
}
