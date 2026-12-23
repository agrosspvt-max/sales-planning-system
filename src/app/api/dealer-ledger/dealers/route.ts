import { handle, ok, requireAuth } from "@/lib/http";
import { searchLedgerDealers } from "@/features/ledger/service.server";

export async function GET(req: Request) {
  return handle(async () => {
    const ctx = await requireAuth();
    return ok(await searchLedgerDealers(ctx, new URL(req.url).searchParams.get("q") ?? ""));
  });
}
