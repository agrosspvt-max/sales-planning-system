import { handle, ok, requireAuth } from "@/lib/http";
import { listLedgerDealers } from "@/features/ledger/service.server";

export async function GET() {
  return handle(async () => ok(await listLedgerDealers(await requireAuth())));
}
