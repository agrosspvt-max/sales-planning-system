import Link from "next/link";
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
    <>
      {hasAdminPermission(ctx, "dealerAlias") && <Link className="mb-3 inline-flex text-sm text-primary hover:underline" href="/planning/dealer-alias">Resolve dealer match</Link>}
      <TallySettings
        daybookMonth={daybookSyncEnabled() ? indiaDay().slice(0, 7) : undefined}
        sales={salesSyncEnabled()}
        canRefresh={hasAdminPermission(ctx, "tallyConnection", "refresh")}
        canManageConnector={ctx.role === Role.SUPER_ADMIN}
      />
    </>
  );
}
