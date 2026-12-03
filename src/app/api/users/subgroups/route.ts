import type { NextRequest } from "next/server";
import { handle, ok, requireAuth } from "@/lib/http";
import { createUserSubgroup, listUserSubgroups } from "@/features/users/subgroup-users.server";

export async function GET() {
  return handle(async () => ok(await listUserSubgroups(await requireAuth())));
}

export async function POST(req: NextRequest) {
  return handle(async () => {
    const auth = await requireAuth();
    return ok(await createUserSubgroup(auth, await req.json()), 201);
  });
}
