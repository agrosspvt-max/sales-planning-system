import { handle, ok, requireAuth } from "@/lib/http";
import { ledgerPage } from "@/features/ledger/view.server";

export async function GET(req: Request, { params }: { params: Promise<{ dealerId: string }> }) {
  return handle(async () => {
    const ctx = await requireAuth();
    const query = new URL(req.url).searchParams;
    return ok(
      await ledgerPage(ctx, (await params).dealerId, {
        from: query.get("from"),
        to: query.get("to"),
        page: Number(query.get("page") ?? 1),
      }),
    );
  });
}
