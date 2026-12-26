import { NextResponse } from "next/server";
import { ApiError, requireAuth } from "@/lib/http";
import { requireAccountOwner } from "@/features/accounts/service.server";
import { isTestingApp, siteUrl } from "@/features/testing/environment";
import { createHandoff, handoffSecret } from "@/features/testing/handoff";

export const dynamic = "force-dynamic";

/** Production's "Testing Workspace" menu entry. Only the account owner gets a note to the testing site. */
export async function GET() {
  const url = siteUrl(process.env.TESTING_WORKSPACE_URL), secret = handoffSecret(process.env.TESTING_HANDOFF_SECRET);
  if (isTestingApp() || !url || !secret) return new Response("Not found", { status: 404 });
  try {
    await requireAccountOwner(await requireAuth());
  } catch (error) {
    if (error instanceof ApiError) return new Response(error.message, { status: error.status });
    throw error;
  }
  const target = new URL("/testing-access", url);
  target.searchParams.set("token", createHandoff(secret));
  return NextResponse.redirect(target, { headers: { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" } });
}
