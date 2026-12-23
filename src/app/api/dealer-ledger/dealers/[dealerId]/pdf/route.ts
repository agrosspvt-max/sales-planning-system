import { NextResponse } from "next/server";
import { z } from "zod";
import { handle, requireAuth } from "@/lib/http";
import { sameOrigin } from "@/features/tally/service.server";
import { ledgerPdf } from "@/features/ledger/view.server";

export const runtime = "nodejs";
export const maxDuration = 60;

const body = z
  .object({
    from: z.string().max(10),
    to: z.string().max(10),
    expanded: z.array(z.string().max(120)).max(5000),
  })
  .strict();

export async function POST(req: Request, { params }: { params: Promise<{ dealerId: string }> }) {
  return handle(async () => {
    sameOrigin(req);
    const ctx = await requireAuth();
    const input = body.parse(await req.json());
    const { bytes, fileName } = await ledgerPdf(ctx, (await params).dealerId, input);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `attachment; filename="${fileName}"`,
        "Cache-Control": "private, no-store",
      },
    });
  });
}
