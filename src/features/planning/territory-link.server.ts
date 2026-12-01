import "server-only";
import { Role } from "@prisma/client";
import { isAdministrativeRole, mayEnterPage, type PermissionIdentity } from "@/features/accounts/permissions";
import { prisma } from "@/lib/prisma";

/**
 * Where the Sales Planning "Territory Plan" button goes: an administrator opens the first state (switch with
 * the States filter there); a Regional Manager or Sales Officer opens their own state. Null hides the button
 * (no state, or a custom admin without access to Territory Plan).
 */
export async function territoryPlanHref(user: PermissionIdentity & { id: string }): Promise<string | null> {
  if (isAdministrativeRole(user.role)) {
    const first = await prisma.userGroup.findFirst({ orderBy: { name: "asc" }, select: { id: true } });
    const href = first ? `/planning/group/${first.id}` : null;
    return href && mayEnterPage(user, href) ? href : null;
  }
  if (user.role !== Role.REGIONAL_MANAGER && user.role !== Role.SALES_OFFICER) return null;
  const own = await prisma.user.findUnique({ where: { id: user.id }, select: { groupId: true } });
  return own?.groupId ? `/planning/group/${own.groupId}` : null;
}
