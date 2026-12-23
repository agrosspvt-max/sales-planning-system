import { isAdministrativeRole } from "@/features/accounts/permissions";
import { Role } from "@prisma/client";
import { notFound } from "next/navigation";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { Forbidden } from "@/components/layout/forbidden";
import { GroupPlanPage } from "@/features/planning/group-plan-page";
import { daybookSyncEnabled, salesSyncEnabled } from "@/features/tally/rollout";

/**
 * Territory Plan — read-only. Admins: any state, with Excel export. Regional Managers: their own state.
 * Sales Officers: their own state, limited to their own figures. The report APIs enforce the same scope.
 */
export default async function Page({ params }: { params: Promise<{ groupId: string }> }) {
  const { groupId } = await params;
  const session = await auth();
  const role = session!.user.role;
  const isAdmin = isAdministrativeRole(role);
  if (!isAdmin && role !== Role.REGIONAL_MANAGER && role !== Role.SALES_OFFICER) return <Forbidden />;
  const [group, viewer] = (await Promise.all([
    prisma.userGroup.findUnique({ where: { id: groupId }, select: { name: true } }),
    isAdmin ? null : prisma.user.findUnique({ where: { id: session!.user.id }, select: { id: true, name: true, groupId: true } }),
  ])) as [{ name: string } | null, { id: string; name: string; groupId: string | null } | null];
  if (!group) notFound();
  if (!isAdmin && viewer?.groupId !== groupId) return <Forbidden />;
  const officer = role === Role.SALES_OFFICER && viewer ? { id: viewer.id, name: viewer.name } : undefined;
  return <GroupPlanPage key={groupId} groupId={groupId} groupName={group.name} showUnplanned recoveryUnplanned={daybookSyncEnabled()} access={{ isAdmin, officer, tallySales: salesSyncEnabled() }} />;
}
