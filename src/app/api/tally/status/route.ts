import { handle, ok, requireAuth } from "@/lib/http";
import { assertEnabled, assertTallyPermission, status } from "@/features/tally/service.server";
export async function GET() {
  return handle(async () => {
    assertEnabled();
    assertTallyPermission(await requireAuth());
    return ok(await status());
  });
}
