import { requireAuth, ApiError } from "@/lib/http";
import { Role } from "@prisma/client";
import { TallySettings } from "@/features/tally/settings";

/** Tally Connection — Super Admin only. Bill-wise Aging / outstanding sync for current-month Recovery plans. */
export default async function Page() {
  const ctx = await requireAuth();
  if (ctx.role !== Role.SUPER_ADMIN)
    throw new ApiError(403, "Only the Super Admin can configure Tally");
  return <TallySettings />;
}
