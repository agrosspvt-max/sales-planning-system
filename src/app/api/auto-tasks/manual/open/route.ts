import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { listOfficerOpenTasks } from "@/features/planning-tasks/manual-tasks.server";

/** One officer's open tasks, for review and cancelling. */
export async function GET(req: NextRequest) {
  return handle(async () => ok(await listOfficerOpenTasks(await requireAuth(), req.nextUrl.searchParams.get("officerId") ?? "")));
}
