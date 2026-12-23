import { ApiError, handle, ok, requireAuth } from "@/lib/http";
import { loadLedger } from "@/features/ledger/service.server";

/** One row's breakdown. Access is checked again here: a row key only opens within its own dealer's statement. */
export async function GET(req: Request, { params }: { params: Promise<{ dealerId: string }> }) {
  return handle(async () => {
    const ctx = await requireAuth();
    const query = new URL(req.url).searchParams;
    const key = query.get("row") ?? "";
    const data = await loadLedger(ctx, (await params).dealerId, { from: query.get("from"), to: query.get("to") }, [key]);
    const detail = data.details.get(key);
    if (!detail) throw new ApiError(404, "Details for this transaction are not available. Refresh the statement and try again.");
    return ok(detail);
  });
}
