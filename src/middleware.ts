import NextAuth from "next-auth";
import { authConfig } from "@/auth.config";
import { NextResponse } from "next/server";
import { isConnectorPath } from "@/features/testing/environment";

const { auth: withAuth } = NextAuth(authConfig);

export const middleware = withAuth((req) => {
  // The `authorized` callback in authConfig decides access; this wrapper is
  // required so Next.js applies it as middleware.
  if (process.env.APP_ENV === "testing" && req.nextUrl.pathname.startsWith("/api/")) {
    const path = req.nextUrl.pathname;
    // The office connector never reaches this site, and nothing but sign-in and the scheduled job (own secret) opens without the owner.
    if (isConnectorPath(path)) return NextResponse.json({ error: "Not found" }, { status: 404 });
    if (!req.auth?.user?.testingOwner && !path.startsWith("/api/auth/") && !["/api/auto-tasks/schedule/run", ...(req.method === "GET" ? ["/api/testing/connector"] : [])].includes(path))
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
  }
  const headers = new Headers(req.headers);
  // Overwrite untrusted client headers on every page/API request.
  headers.set("x-account-request-path", req.nextUrl.pathname);
  headers.set("x-account-request-method", req.method);
  return NextResponse.next({ request: { headers } });
});

export default middleware;

export const config = {
  // Pages and APIs need trusted request context. API authentication remains in the
  // handlers so authorization failures retain JSON responses rather than redirects.
  matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"],
};
