import { handle, ok, requireAuth } from "@/lib/http";
import { tallyIssues } from "@/features/tally/issues.server";

export async function GET() {
  return handle(async () => ok(await tallyIssues(await requireAuth())));
}
