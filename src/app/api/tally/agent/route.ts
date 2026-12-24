import { after } from "next/server";
import { handle, ok } from "@/lib/http";
import { agent, readBody } from "@/features/tally/service.server";
import { trimSyncCopiesQuietly } from "@/features/tally/sync-copies.server";
export const runtime = "nodejs";
export const maxDuration = 60;
export async function POST(req: Request) {
  return handle(async () => {
    const body = await readBody(req);
    const reply = await agent(req, body);
    if (body?.action === "complete") after(trimSyncCopiesQuietly);
    return ok(reply);
  });
}
