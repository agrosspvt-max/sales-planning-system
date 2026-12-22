import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { listMyTaskNotes } from "@/features/daily-work/calendar-task-materialization.server";

/** The caller's own task Details for one Daily Work date (read through ⓘ). */
export async function GET(req: NextRequest) {
  return handle(async () => ok(await listMyTaskNotes(await requireAuth(), req.nextUrl.searchParams.get("date"))));
}
