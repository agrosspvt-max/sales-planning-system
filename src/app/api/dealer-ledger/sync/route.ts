import { z } from "zod";
import { handle, ok, requireAuth } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { requestLedgerSync } from "@/features/ledger/service.server";

export async function POST(req: Request) {
  return handle(async () => {
    sameOrigin(req);
    const ctx = await requireAuth();
    const input = z.object({ dealerId: z.string().min(1).max(64), from: z.string().max(10), to: z.string().max(10) }).strict().parse(await req.json());
    return ok(await requestLedgerSync(ctx, input.dealerId, input));
  });
}
