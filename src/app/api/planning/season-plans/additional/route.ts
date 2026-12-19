export const maxDuration = 60;
import { type NextRequest } from "next/server";
import { z } from "zod";
import { handle, ok, requireAuth } from "@/lib/http";
import { addAdditionalDealer, getAdditionalFile, listAdditionalFiles, removeAdditionalDealer } from "@/features/planning/additional-plan.server";

const scope = z.object({ seasonId: z.string().min(1), officerId: z.string().min(1) });

export async function GET(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const q = req.nextUrl.searchParams;
    if (!q.has("seasonId") && !q.has("officerId")) return ok(await listAdditionalFiles(ctx));
    const input = scope.parse(Object.fromEntries(q));
    return ok(await getAdditionalFile(ctx, input.seasonId, input.officerId));
  });
}

export async function POST(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const input = scope.extend({ dealerId: z.string().min(1) }).parse(await req.json());
    return ok(await addAdditionalDealer(ctx, input.seasonId, input.officerId, input.dealerId), 201);
  });
}

export async function DELETE(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const input = z.object({ planId: z.string().min(1), dealerId: z.string().min(1) }).parse(Object.fromEntries(req.nextUrl.searchParams));
    return ok(await removeAdditionalDealer(ctx, input.planId, input.dealerId));
  });
}
