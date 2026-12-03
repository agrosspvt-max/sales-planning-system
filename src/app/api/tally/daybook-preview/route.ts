import { ApiError, handle, ok, requireAuth } from "@/lib/http";
import { assertTallyPermission, readBody, sameOrigin } from "@/features/tally/service.server";
import { DAYBOOK_DISABLED_MESSAGE, daybookSyncEnabled } from "@/features/tally/rollout";
import { DAYBOOK_PREVIEW_BYTES } from "@/features/tally/daybook-preview";
import { previewDaybook } from "@/features/tally/daybook-preview.server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  return handle(async () => {
    sameOrigin(req);
    assertTallyPermission(await requireAuth());
    if (!daybookSyncEnabled()) throw new ApiError(404, DAYBOOK_DISABLED_MESSAGE);
    return ok(await previewDaybook(await readBody(req, DAYBOOK_PREVIEW_BYTES)));
  });
}
