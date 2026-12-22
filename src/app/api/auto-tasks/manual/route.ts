import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { createManualTask, manualTaskOptions } from "@/features/planning-tasks/manual-tasks.server";

/** Auto Task Management → Manual Tasks: the officers and sections to choose from (GET) and assigning a task (POST). */
export async function GET() {
  return handle(async () => ok(await manualTaskOptions(await requireAuth())));
}

export async function POST(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await createManualTask(auth, await req.json().catch(() => ({}))));
  });
}
