import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { adminAbandonPlanningTask } from "@/features/planning-tasks/service.server";

export async function POST(req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const auth = await requireAuth();
    const { id } = await params;
    return ok(await adminAbandonPlanningTask(auth, id, await req.json().catch(() => ({}))));
  });
}
