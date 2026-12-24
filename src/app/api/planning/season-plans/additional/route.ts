export const maxDuration = 60;
import { type NextRequest } from "next/server";
import { z } from "zod";
import { handle, ok, requireAuth } from "@/lib/http";
import {
  addAdditionalDealer, additionalRequestOptions, createAdditionalRequest, listAdditionalRequests, removeAdditionalDealer, requestDealerOptions, unverifiedAppointments,
} from "@/features/planning/additional-plan.server";

const dealer = z.object({ planId: z.string().min(1), dealerId: z.string().min(1) });
const create = z.object({
  seasonId: z.string().min(1), dealerType: z.enum(["NEW", "EXISTING"]), planType: z.enum(["SEASONAL", "MONTHLY", "BOTH"]), seasonMonthId: z.string().min(1).nullish(),
});

/** GET: every request · ?view=options: what can be created · ?view=unverified: appointments to verify · ?planId=: dealers this request may use. */
export async function GET(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const q = req.nextUrl.searchParams;
    const planId = q.get("planId");
    if (planId) return ok(await requestDealerOptions(ctx, planId));
    if (q.get("view") === "options") return ok(await additionalRequestOptions(ctx));
    if (q.get("view") === "unverified") return ok(await unverifiedAppointments(ctx));
    return ok(await listAdditionalRequests(ctx));
  });
}

/** POST: create a request, or add a dealer to one. */
export async function POST(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const body = await req.json();
    const adding = dealer.safeParse(body);
    if (adding.success) return ok(await addAdditionalDealer(ctx, adding.data.planId, adding.data.dealerId), 201);
    return ok(await createAdditionalRequest(ctx, create.parse(body)), 201);
  });
}

export async function DELETE(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const input = dealer.parse(Object.fromEntries(req.nextUrl.searchParams));
    return ok(await removeAdditionalDealer(ctx, input.planId, input.dealerId));
  });
}
