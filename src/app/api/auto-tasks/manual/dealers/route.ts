import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { manualTaskDealers } from "@/features/planning-tasks/manual-tasks.server";

/** The chosen officer's own current dealers (Sales / Recovery tasks). */
export async function GET(req: NextRequest) {
  return handle(async () => ok(await manualTaskDealers(await requireAuth(), req.nextUrl.searchParams.get("ownerId") ?? "")));
}
