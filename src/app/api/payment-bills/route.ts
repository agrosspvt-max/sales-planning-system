import type { NextRequest } from "next/server";
import { z } from "zod";
import { handle, ok, requireAuth } from "@/lib/http";
import { getDealerBillHistory, listBillDealers } from "@/features/payments/dealer-bills.server";

const dealerIdSchema = z.string().trim().min(1).max(128);

export function GET(req: NextRequest) {
  return handle(async () => {
    const ctx = await requireAuth();
    const dealerId = req.nextUrl.searchParams.get("dealerId");
    return ok(dealerId === null ? await listBillDealers(ctx) : await getDealerBillHistory(ctx, dealerIdSchema.parse(dealerId)));
  });
}
