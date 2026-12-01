import { requireAuth, ApiError } from "@/lib/http";
import { Role } from "@prisma/client";
import { TallySettings } from "@/features/tally/settings";
import { indiaDay } from "@/features/tally/billwise";
import { daybookSyncEnabled } from "@/features/tally/rollout";

/** Tally Connection — Super Admin only. Bill-wise Aging sync; Daybook sync and review when TALLY_DAYBOOK_SYNC_ENABLED is on. */
export default async function Page() {
  const ctx = await requireAuth();
  if (ctx.role !== Role.SUPER_ADMIN)
    throw new ApiError(403, "Only the Super Admin can configure Tally");
  return <TallySettings daybookMonth={daybookSyncEnabled() ? indiaDay().slice(0, 7) : undefined} />;
}
