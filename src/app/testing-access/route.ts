import type { NextRequest } from "next/server";
import { AuthError } from "next-auth";
import { signIn } from "@/auth";
import { isTestingApp } from "@/features/testing/environment";

export const dynamic = "force-dynamic";

/** The testing site's only door: production's owner arrives here with a one-time signed note. */
export async function GET(req: NextRequest) {
  if (!isTestingApp()) return new Response("Not found", { status: 404 });
  try {
    await signIn("testing", { token: req.nextUrl.searchParams.get("token") ?? "", redirectTo: "/testing-settings?welcome=1" });
  } catch (error) {
    if (!(error instanceof AuthError)) throw error; // the redirect of a successful sign-in is thrown as well
  }
  return Response.redirect(new URL("/login?refused=1", req.url));
}
