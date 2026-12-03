import type { NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { getUserDistrict, updateDistrictMembers } from "@/features/users/district-users.server";

type RouteContext = { params: Promise<{ districtId: string }> };

export async function GET(_req: NextRequest, { params }: RouteContext) {
  return handle(async () => {
    const auth = await requireAuth();
    const { districtId } = await params;
    return ok(await getUserDistrict(auth, districtId));
  });
}

export async function PATCH(req: NextRequest, { params }: RouteContext) {
  return handle(async () => {
    const auth = await requireAuth();
    const { districtId } = await params;
    return ok(await updateDistrictMembers(auth, districtId, await req.json()));
  });
}
