import { after } from "next/server";
import { handle, ok } from "@/lib/http";
import { daybookAgent } from "@/features/tally/daybook.server";
import { DAYBOOK_PREVIEW_BYTES } from "@/features/tally/daybook-preview";
import { readBody } from "@/features/tally/service.server";
import { trimSyncCopiesQuietly } from "@/features/tally/sync-copies.server";

export const runtime = "nodejs";
export const maxDuration = 60;

export async function POST(req: Request) {
  return handle(async () => {
    const body = await readBody(req, DAYBOOK_PREVIEW_BYTES);
    const reply = await daybookAgent(req, body);
    if (body?.action === "complete") after(trimSyncCopiesQuietly);
    return ok(reply);
  });
}
