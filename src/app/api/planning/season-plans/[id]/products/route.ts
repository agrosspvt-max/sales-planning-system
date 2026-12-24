import { type NextRequest } from "next/server";
import { z } from "zod";
import { handle, ok, requireAuth } from "@/lib/http";
import { addSeasonalProduct, seasonalProductCandidates } from "@/features/planning/service.server";

type Params = { params: Promise<{ id: string }> };

/** Catalogue products that `?dealerId=` does not have in this seasonal plan yet. */
export async function GET(req: NextRequest, { params }: Params) {
  return handle(async () => ok(await seasonalProductCandidates(await requireAuth(), (await params).id, z.string().min(1).parse(req.nextUrl.searchParams.get("dealerId")))));
}

/** Add one of them to the plan, at zero, for every dealer that does not have it. */
export async function POST(req: NextRequest, { params }: Params) {
  return handle(async () => ok(await addSeasonalProduct(await requireAuth(), (await params).id, z.object({ productId: z.string().min(1) }).parse(await req.json()).productId)));
}
