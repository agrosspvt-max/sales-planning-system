import "server-only";

import { Prisma, Role } from "@prisma/client";
import { z } from "zod";
import { assertAdminPermission, isAdministrativeRole } from "@/features/accounts/permissions";
import { ApiError } from "@/lib/api-error";
import { writeAudit } from "@/lib/audit";
import { cleanDistrictName, DISTRICT_NAME_MAX, districtKey } from "@/lib/district-master";
import type { AuthContext } from "@/lib/http";
import { prisma } from "@/lib/prisma";

const rosterUsers = {
  deletedAt: null,
  role: { in: [Role.SALES_OFFICER, Role.REGIONAL_MANAGER] },
} satisfies Prisma.UserWhereInput;

const districtFields = {
  id: true,
  name: true,
  isActive: true,
  group: { select: { id: true, name: true } },
} satisfies Prisma.DistrictSelect;

function assertRosterPermission(ctx: AuthContext, action: "read" | "create" | "update") {
  if (!isAdministrativeRole(ctx.role)) throw new ApiError(403, "Only an Admin can manage district rosters");
  assertAdminPermission(ctx, "users", action);
}

export async function listUserDistricts(ctx: AuthContext) {
  assertRosterPermission(ctx, "read");
  return prisma.district.findMany({
    select: {
      ...districtFields,
      _count: { select: { memberships: { where: { user: rosterUsers } } } },
    },
    orderBy: [{ group: { name: "asc" } }, { name: "asc" }, { id: "asc" }],
  });
}

export async function getUserDistrict(ctx: AuthContext, districtId: string) {
  assertRosterPermission(ctx, "read");
  const district = await prisma.district.findUnique({
    where: { id: districtId },
    select: {
      ...districtFields,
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
  if (!district) throw new ApiError(404, "District not found");
  return district;
}

const districtInput = z.object({
  groupId: z.string().min(1),
  name: z.string().transform(cleanDistrictName).pipe(
    z.string().max(DISTRICT_NAME_MAX).refine((name) => Boolean(districtKey(name)), "Enter a district name"),
  ),
});

export async function createUserDistrict(ctx: AuthContext, raw: unknown) {
  assertRosterPermission(ctx, "create");
  const { name, groupId } = districtInput.parse(raw);
  const nameKey = districtKey(name);
  try {
    return await prisma.$transaction(async (tx) => {
      const state = await tx.userGroup.findUnique({ where: { id: groupId }, select: { name: true } });
      if (!state) throw new ApiError(404, "State not found");
      const alias = await tx.districtAlias.findUnique({
        where: { groupId_aliasKey: { groupId, aliasKey: nameKey } },
        select: { district: { select: { name: true } } },
      });
      if (alias) throw new ApiError(409, `This name is an existing alias for ${alias.district.name}`);

      const district = await tx.district.create({
        data: { name, nameKey, groupId, createdById: ctx.userId },
        select: districtFields,
      });
      await writeAudit({
        userId: ctx.userId, actorDesignation: ctx.designation, action: "CREATE", entity: "district",
        entityId: district.id, summary: `Created district "${name}" in ${state.name}`,
      }, tx);
      return district;
    });
  } catch (error) {
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === "P2002") {
      throw new ApiError(409, "A district with this name already exists in this state");
    }
    throw error;
  }
}

const memberInput = z.discriminatedUnion("action", [
  z.object({ action: z.literal("add"), userIds: z.array(z.string().min(1)).min(1) }),
  z.object({ action: z.literal("remove"), userId: z.string().min(1) }),
]);

export async function updateDistrictMembers(ctx: AuthContext, districtId: string, raw: unknown) {
  assertRosterPermission(ctx, "update");
  const change = memberInput.parse(raw);
  return prisma.$transaction(async (tx) => {
    const district = await tx.district.findUnique({ where: { id: districtId }, select: districtFields });
    if (!district) throw new ApiError(404, "District not found");

    let count: number;
    let summary: string;
    if (change.action === "add") {
      if (!district.isActive) throw new ApiError(409, "Activate this district before adding users");
      const ids = [...new Set(change.userIds)];
      const eligible = await tx.user.count({ where: { ...rosterUsers, id: { in: ids }, isActive: true } });
      if (eligible !== ids.length) {
        throw new ApiError(422, "Some selected users are unavailable. Refresh the list and try again.");
      }
      ({ count } = await tx.districtUser.createMany({
        data: ids.map((userId) => ({ districtId, userId })),
        skipDuplicates: true,
      }));
      summary = `Added ${count} user(s) to ${district.name} (${district.group.name})`;
    } else {
      const user = await tx.user.findUnique({ where: { id: change.userId }, select: { username: true } });
      ({ count } = await tx.districtUser.deleteMany({ where: { districtId, userId: change.userId } }));
      summary = `Removed ${user?.username ?? change.userId} from ${district.name} (${district.group.name})`;
    }
    if (count) {
      await writeAudit({
        userId: ctx.userId, actorDesignation: ctx.designation, action: "UPDATE", entity: "district",
        entityId: districtId, summary,
      }, tx);
    }
    return { count };
  });
}
