import "server-only";

import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { assertAdminPermission, isAdministrativeRole } from "@/features/accounts/permissions";
import { ApiError } from "@/lib/api-error";
import { writeAudit } from "@/lib/audit";
import type { AuthContext } from "@/lib/http";
import { prisma } from "@/lib/prisma";

const rosterUsers = {
  deletedAt: null,
  role: { in: [Role.SALES_OFFICER, Role.REGIONAL_MANAGER] },
} satisfies Prisma.UserWhereInput;

const subgroupFields = {
  id: true,
  name: true,
  group: { select: { id: true, name: true } },
} satisfies Prisma.UserSubgroupSelect;

function assertRosterPermission(ctx: AuthContext, action: "read" | "create" | "update") {
  if (!isAdministrativeRole(ctx.role)) throw new ApiError(403, "Only an Admin can manage subgroups");
  assertAdminPermission(ctx, "users", action);
}

export async function listUserSubgroups(ctx: AuthContext) {
  assertRosterPermission(ctx, "read");
  return prisma.userSubgroup.findMany({
    select: {
      ...subgroupFields,
      _count: { select: { memberships: { where: { user: rosterUsers } } } },
    },
    orderBy: [{ group: { name: "asc" } }, { name: "asc" }, { id: "asc" }],
  });
}

export async function getUserSubgroup(ctx: AuthContext, subgroupId: string) {
  assertRosterPermission(ctx, "read");
  const subgroup = await prisma.userSubgroup.findUnique({
    where: { id: subgroupId },
    select: {
      ...subgroupFields,
      memberships: {
        where: { user: rosterUsers },
        orderBy: [{ user: { name: "asc" } }, { user: { username: "asc" } }],
        select: {
          user: {
            select: {
              id: true, name: true, username: true, role: true, isActive: true,
              group: { select: { name: true } },
            },
          },
        },
      },
    },
  });
  if (!subgroup) throw new ApiError(404, "Subgroup not found");
  return subgroup;
}

const subgroupInput = z.object({
  groupId: z.string().min(1),
  name: z.string()
    .transform((name) => name.normalize("NFC").replace(/\s+/g, " ").trim())
    .pipe(z.string().min(1, "Enter a subgroup name").max(120)),
});

export async function createUserSubgroup(ctx: AuthContext, raw: unknown) {
  assertRosterPermission(ctx, "create");
  const { name, groupId } = subgroupInput.parse(raw);
  const nameKey = name.toLowerCase();
  try {
    return await prisma.$transaction(async (tx) => {
      const state = await tx.userGroup.findUnique({ where: { id: groupId }, select: { name: true } });
      if (!state) throw new ApiError(404, "State not found");
      const subgroup = await tx.userSubgroup.create({
        data: { name, nameKey, groupId },
        select: subgroupFields,
      });
      await writeAudit({
        userId: ctx.userId, actorDesignation: ctx.designation, action: "CREATE", entity: "userSubgroup",
        entityId: subgroup.id, summary: `Created subgroup "${name}" in ${state.name}`,
      }, tx);
      return subgroup;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "A subgroup with this name already exists in this state");
    }
    throw error;
  }
}

const memberInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), userIds: z.array(z.string().min(1)).min(1) }),
  z.object({ action: z.literal("remove"), userId: z.string().min(1) }),
]);

export async function updateSubgroupMembers(ctx: AuthContext, subgroupId: string, raw: unknown) {
  assertRosterPermission(ctx, "update");
  const change = memberInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const subgroup = await tx.userSubgroup.findUnique({ where: { id: subgroupId }, select: subgroupFields });
    if (!subgroup) throw new ApiError(404, "Subgroup not found");

    let count: number;
    let summary: string;
    if (change.action === "add") {
      const ids = [...new Set(change.userIds)];
      const eligible = await tx.user.count({ where: { ...rosterUsers, id: { in: ids }, isActive: true } });
      if (eligible !== ids.length) {
        throw new ApiError(422, "Some selected users are unavailable. Refresh the list and try again.");
      }
      ({ count } = await tx.userSubgroupMember.createMany({
        data: ids.map((userId) => ({ subgroupId, userId })),
        skipDuplicates: true,
      }));
      summary = `Added ${count} user(s) to ${subgroup.name} (${subgroup.group.name})`;
    } else {
      const user = await tx.user.findUnique({ where: { id: change.userId }, select: { username: true } });
      ({ count } = await tx.userSubgroupMember.deleteMany({ where: { subgroupId, userId: change.userId } }));
      summary = `Removed ${user?.username ?? change.userId} from ${subgroup.name} (${subgroup.group.name})`;
    }
    if (count) {
      await writeAudit({
        userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "userSubgroup",
        entityId: subgroupId, summary,
      }, tx);
    }
    return { count };
  });
}
