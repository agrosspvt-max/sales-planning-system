import { handle, ok, requireAuth } from "@/lib/http";
import { getAutoTaskBoard } from "@/features/planning-tasks/service.server";

export async function GET() {
  return handle(async () => ok(await getAutoTaskBoard(await requireAuth())));
}
