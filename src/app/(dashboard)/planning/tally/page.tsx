import { requireAuth } from "@/lib/http";
import { hasAdminPermission } from "@/features/accounts/permissions";
import { Role } from "@prisma/client";
import { TallySettings } from "@/features/tally/settings";
import { assertTallyPermission } from "@/features/tally/service.server";
import { indiaDay } from "@/features/tally/billwise";
import { daybookSyncEnabled, salesSyncEnabled } from "@/features/tally/rollout";

export default async function Page() {
  const ctx = await requireAuth();
  assertTallyPermission(ctx);
  return (
    <TallySettings
      daybookMonth={daybookSyncEnabled() ? indiaDay().slice(0, 7) : undefined}
      sales={salesSyncEnabled()}
      canRefresh={hasAdminPermission(ctx, "tallyConnection", "refresh")}
      canManageConnector={ctx.role === Role.SUPER_ADMIN}
      canResolveDealer={hasAdminPermission(ctx, "dealerAlias")}
    />
  );
}
