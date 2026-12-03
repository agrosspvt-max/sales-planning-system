import type { NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { createUserDistrict, listUserDistricts } from "@/features/users/district-users.server";

export async function GET() {
  return handle(async () => ok(await listUserDistricts(await requireAuth())));
}

export async function POST(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await createUserDistrict(auth, await req.json()), 201);
  });
}
