import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { listMyPlanningTasks } from "@/features/planning-tasks/service.server";

export async function GET(req: NextRequest) {
  return handle(async () => ok(await listMyPlanningTasks(await requireAuth(), req.nextUrl.searchParams.get("date"))));
}
