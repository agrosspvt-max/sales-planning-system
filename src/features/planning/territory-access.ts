import { Role } from "@prisma/client";
import { isAdministrativeRole } from "@/features/accounts/permissions";
import { ApiError, type AuthContext } from "@/lib/http";

/**
 * Territory Plan access. Administrators may open any state. A Regional Manager or a Sales Officer may
 * open only their own state, and a Sales Officer is always limited to their own figures: the returned
 * officerId replaces whatever Team Member the request asked for.
 */
export function territoryScope(ctx: Pick<AuthContext, "role" | "groupId" | "userId">, groupId: string): { officerId?: string } {
  if (isAdministrativeRole(ctx.role)) return {};
  if (ctx.role !== Role.REGIONAL_MANAGER && ctx.role !== Role.SALES_OFFICER)
    throw new ApiError(403, "Only an admin, manager or sales officer can view the Territory Plan");
  if (!ctx.groupId || ctx.groupId !== groupId) throw new ApiError(403, "You can only view your own state's Territory Plan");
  return ctx.role === Role.SALES_OFFICER ? { officerId: ctx.userId } : {};
}
