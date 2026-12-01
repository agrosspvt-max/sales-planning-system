import { requireAuth, ApiError } from "@/lib/http";
import { Role } from "@prisma/client";
import { TallySettings } from "@/features/tally/settings";
import { indiaDay } from "@/features/tally/billwise";
import { daybookSyncEnabled, salesSyncEnabled } from "@/features/tally/rollout";

/** Tally Connection — Super Admin only. Aging always; Daybook and Sales sections when their switches are on. */
export default async function Page() {
  const ctx = await requireAuth();
  if (ctx.role !== Role.SUPER_ADMIN)
    throw new ApiError(403, "Only the Super Admin can configure Tally");
  return <TallySettings daybookMonth={daybookSyncEnabled() ? indiaDay().slice(0, 7) : undefined} sales={salesSyncEnabled()} />;
}
