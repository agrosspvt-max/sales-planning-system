import type { NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { getUserSubgroup, updateSubgroupMembers } from "@/features/users/subgroup-users.server";

type RouteContext = { params: Promise<{ subgroupId: string }> };

export async function GET(_req: NextRequest, { params }: RouteContext) {
  return handle(async () => {
    const auth = await requireAuth();
    const { subgroupId } = await params;
    return ok(await getUserSubgroup(auth, subgroupId));
  });
}

export async function PATCH(req: NextRequest, { params }: RouteContext) {
  return handle(async () => {
    const auth = await requireAuth();
    const { subgroupId } = await params;
    return ok(await updateSubgroupMembers(auth, subgroupId, await req.json()));
  });
}
