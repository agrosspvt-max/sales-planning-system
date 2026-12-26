import { NextResponse } from "next/server";
import { ZodError } from "zod";
import { auth } from "@/auth";
import { prisma } from "@/lib/prisma";
import { withDbRetry } from "@/lib/db-retry";
import { sharedAuthUserCache } from "@/lib/auth-user-cache";
import { DATABASE_BUSY_MESSAGE } from "@/lib/db-admission";
import { can, type Action, type Resource } from "@/lib/rbac";
import type { Role } from "@prisma/client";
import { Role as Roles } from "@prisma/client";
import { ApiError } from "@/lib/api-error";
import { assertAdminPermission, canReadSeasonOptions, type AdminModule, type AdminPermissions } from "@/features/accounts/permissions";
export { ApiError } from "@/lib/api-error";

export interface AuthContext {
  userId: string;
  role: Role;
  username: string;
  groupId: string | null; // the caller's group (drives Regional-Manager group scoping)
  designation?: string | null;
  permissions?: AdminPermissions;
  authenticationMethod?: string;
}

type AuthUserRow = {
  id: string;
  role: Role;
  username: string;
  isActive: boolean;
  deletedAt: Date | null;
  sessionValidAfter: Date | null;
  groupId: string | null;
} | null;

/**
 * Per-request auth lookup with single-flight + a short TTL cache.
 *
 * Every API request re-verifies the caller via prisma.user.findUnique. Opening one page fans out to
 * many API calls at once (page data + /api/labels + /api/notifications), each authenticating — so this
 * lookup is, by far, the most-repeated query in the app and a prime contributor to pool pressure.
 *
 *  - SINGLE-FLIGHT: concurrent lookups for the same (userId, iat) share one in-flight query.
 *  - SHORT TTL CACHE (AUTH_CACHE_TTL_MS, default 8s): once resolved, the row is reused for a few
 *    seconds, so a burst of requests (and rapid navigation) issues ONE user query instead of dozens.
 *
 * Security note: this caps how quickly a mid-session change is observed to AUTH_CACHE_TTL_MS — a
 * deactivation / deletion / role change / password-change (sessionValidAfter) takes effect within the
 * TTL rather than instantly. All of those checks still run every request against the (cached) row; only
 * the DB read is throttled. Set AUTH_CACHE_TTL_MS=0 to disable the cache and revert to per-request reads.
 */
const AUTH_TTL_MS = Number(process.env.AUTH_CACHE_TTL_MS ?? 8000);
const authUserCache = sharedAuthUserCache<AuthUserRow>();

function loadAuthUser(id: string, key: string): Promise<AuthUserRow> {
  return authUserCache.load(id, key, AUTH_TTL_MS, () => withDbRetry(() =>
    prisma.user.findUnique({
      where: { id },
      select: { id: true, role: true, username: true, isActive: true, deletedAt: true, sessionValidAfter: true, groupId: true },
    }),
  ));
}

/** Drop a user's cached auth row immediately (call after deactivate/delete/role or password changes). */
export function invalidateAuthCache(userId: string): void {
  authUserCache.invalidate(userId);
}

/**
 * Resolve the current session or throw 401. The session id comes from a JWT, which can
 * outlive the database (e.g. after a re-seed/reset the user row is recreated with a new id).
 * We therefore confirm the user still exists and is active, and return the DB row as the
 * source of truth — so `ctx.userId` is guaranteed to reference a real User and can never
 * violate a foreign key downstream (audit logs, import/onboarding records, etc.).
 */
export async function requireAuth(): Promise<AuthContext> {
  // Testing site only: a half-built dummy company is neither shown nor changed.
  if (process.env.APP_ENV === "testing") await (await import("@/features/testing/building.server")).assertNotBuilding();
  const session = await auth();
  if (!session?.user?.id) {
    console.warn("[requireAuth] 401 — no session/JWT on the request");
    throw new ApiError(401, "Not authenticated");
  }
  // The auth check itself is unchanged; only the DB read is retried on TRANSIENT connectivity errors
  // (e.g. a Neon connection briefly unavailable during a heavy import) so a momentary P1001 does not
  // turn every request into a 500. Security is not affected — the same user validation still runs.
  // Concurrent requests for the same (user, iat) share a single in-flight lookup (see loadAuthUser).
  const iat = session.user.iat;
  if (session.user.role === Roles.CUSTOM_ADMIN) {
    // auth() already validated the current DB account and grants; never use the TTL cache.
    return { userId: session.user.id, role: session.user.role, username: session.user.username,
      groupId: null, designation: session.user.designation, permissions: session.user.permissions, authenticationMethod: session.user.authenticationMethod };
  }
  const user = await loadAuthUser(session.user.id, `${session.user.id}:${typeof iat === "number" ? iat : "0"}`);
  // Every request re-verifies the DB user: must exist, not be soft-deleted, and be active — so
  // deactivating/deleting a user takes effect immediately, even for an already-issued JWT. The most
  // common cause of "found=false" is a JWT that outlived the database (user row recreated by a
  // migration / re-seed with a new id) — the client signs out + redirects to /login on this 401.
  if (!user || user.deletedAt || !user.isActive) {
    console.warn(`[requireAuth] 401 — DB user check failed (id=${session.user.id}, found=${!!user}, deleted=${!!user?.deletedAt}, active=${user?.isActive ?? "n/a"})`);
    throw new ApiError(401, "Your session is no longer valid. Please sign in again.");
  }
  // Sessions issued before a password change / forced logout are rejected (iat in seconds).
  if (user.sessionValidAfter && (typeof iat !== "number" || iat * 1000 < user.sessionValidAfter.getTime())) {
    console.warn(`[requireAuth] 401 — session predates sessionValidAfter (id=${session.user.id})`);
    throw new ApiError(401, "Your session has expired. Please sign in again.");
  }
  return { userId: user.id, role: user.role, username: user.username, groupId: user.groupId, authenticationMethod: session.user.authenticationMethod };
}

/** Resolve the session and assert a permission, or throw 401/403. */
export async function requirePermission(
  resource: Resource,
  action: Action,
): Promise<AuthContext> {
  const ctx = await requireAuth();
  if (ctx.role === Roles.CUSTOM_ADMIN) {
    if (resource === "seasons" && action === "read" && canReadSeasonOptions(ctx)) return ctx;
    assertAdminPermission(ctx, resource === "announcements" ? "announcementMaster" : resource === "dealerTags" ? "tagMaster" : resource as AdminModule, action);
    return ctx;
  }
  if (!can(ctx.role, resource, action)) {
    throw new ApiError(403, "You do not have permission to perform this action");
  }
  return ctx;
}

export function ok<T>(data: T, status = 200) {
  return NextResponse.json(data, { status });
}

/** Wrap a route handler with uniform error handling. The handler itself must never throw. */
export function handle(fn: () => Promise<NextResponse>) {
  return fn().catch(async (error: unknown) => {
    // Any failure while classifying/serialising the error must still yield a valid response,
    // never a second crash that masks the original problem.
    try {
      if (error instanceof ApiError) {
        // A labeled error carries an editable label: show the administrator's current wording (placeholders filled), never a stale default.
        const labeled = error as ApiError & { labelKey?: string; labelVars?: Record<string, string | number> };
        let message = error.message;
        if (labeled.labelKey) {
          try {
            const { getResolvedLabels } = await import("@/features/labels/service.server");
            const text = (await getResolvedLabels() as Record<string, string>)[labeled.labelKey];
            if (text) message = text.replace(/\{(\w+)\}/g, (m, k: string) => (labeled.labelVars && k in labeled.labelVars ? String(labeled.labelVars[k]) : m));
          } catch { /* labels unavailable → the default wording already in the message */ }
        }
        return NextResponse.json({ error: message }, { status: error.status });
      }
      if (error instanceof ZodError) {
        return NextResponse.json(
          { error: "Validation failed", issues: error.flatten().fieldErrors },
          { status: 422 },
        );
      }
      if (prismaErrorCode(error) === "P2024") {
        // Do not retry a saturated pool (which amplifies the queue) or render the Prisma stack through
        // Next's source-map parser. An overload is a temporary service failure, not a lost session.
        console.warn("[database] connection pool exhausted");
        return NextResponse.json({ error: DATABASE_BUSY_MESSAGE }, { status: 503, headers: { "Retry-After": "3" } });
      }
      if (prismaErrorCode(error) === "P2002") {
        // Log the exact constraint so root causes are never masked by the generic message.
        const target = (error as { meta?: { target?: unknown } }).meta?.target;
        const targetStr = Array.isArray(target) ? target.join(", ") : String(target ?? "unknown");
        console.error("P2002 unique constraint violation on:", targetStr, "\n", error);
        return NextResponse.json(
          { error: `A record with this value already exists (${targetStr})` },
          { status: 409 },
        );
      }
      if (prismaErrorCode(error) === "P2003") {
        // Foreign-key violation — typically a referenced record that no longer exists
        // (e.g. a stale session id). Surface it clearly rather than as a raw 500.
        return NextResponse.json(
          { error: "A referenced record no longer exists. Please refresh and sign in again." },
          { status: 409 },
        );
      }
      console.error(error);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    } catch (handlerError) {
      console.error("Error handler failed:", handlerError, "— original error:", error);
      return NextResponse.json({ error: "Internal server error" }, { status: 500 });
    }
  });
}

function prismaErrorCode(error: unknown): string | undefined {
  return typeof error === "object" && error !== null && "code" in error
    ? (error as { code?: string }).code
    : undefined;
}
