import { type NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { verifyExistingAppointment } from "@/features/party-planning/monthly.server";

export async function POST(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  return handle(async () => {
    const ctx = await requireAuth();
    const { id } = await context.params;
    return ok(await verifyExistingAppointment(ctx, id, await req.json()));
  });
}
