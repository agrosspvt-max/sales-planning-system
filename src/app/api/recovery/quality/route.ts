import { handle, ok, requirePermission } from "@/lib/http";
import { getRecoveryQuality } from "@/features/recovery/quality.server";

export async function GET(request: Request) {
  return handle(async () => {
    const ctx = await requirePermission("recoveryPlanning", "read");
    return ok(await getRecoveryQuality(ctx, Object.fromEntries(new URL(request.url).searchParams)));
  });
}
