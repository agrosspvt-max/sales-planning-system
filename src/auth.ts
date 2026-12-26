import NextAuth, { type NextAuthResult } from "next-auth";
import Credentials from "next-auth/providers/credentials";
import bcrypt from "bcryptjs";
import { Role } from "@prisma/client";
import { authConfig } from "@/auth.config";
import { prisma } from "@/lib/prisma";
import { loginSchema } from "@/lib/validations/auth";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { ApiError } from "@/lib/api-error";
import { mayEnterPage, type AdminPermissions } from "@/features/accounts/permissions";
import { assertApiAccess } from "@/features/accounts/route-permissions";
import { isTestingApp } from "@/features/testing/environment";
import { openWithHandoff, testAs } from "@/features/testing/access.server";

const nextAuth: NextAuthResult = NextAuth({
  ...authConfig,
  providers: [
    // Primary login used by Sales Officers, RMs and admins (username + password). UNCHANGED.
    Credentials({
      credentials: {
        username: { label: "Username", type: "text" },
        password: { label: "Password", type: "password" },
      },
      authorize: async (credentials) => {
        if (isTestingApp()) return null; // dummy accounts have no passwords; the owner arrives from production
        const parsed = loginSchema.safeParse(credentials);
        if (!parsed.success) return null;

        const { username, password } = parsed.data;
        const user = await prisma.user.findUnique({ where: { username } });
        if (!user || !user.isActive || user.deletedAt) return null;

        const valid = await bcrypt.compare(password, user.passwordHash);
        if (!valid) return null;

        return {
          id: user.id,
          name: user.name,
          username: user.username,
          role: user.role,
        };
      },
    }),

    // The Testing Workspace's only sign-in. On production it is always refused.
    Credentials({
      id: "testing",
      credentials: { token: {}, userId: {} },
      authorize: async (credentials) => {
        if (!isTestingApp()) return null;
        if (credentials.token !== undefined) return openWithHandoff(String(credentials.token));
        // "Test as": only a session that already belongs to the workspace owner may switch account.
        const current = await nextAuth.auth();
        return current?.user?.testingOwner ? testAs(String(credentials.userId ?? "") || null) : null;
      },
    }),
  ],
});

export const { handlers, signIn, signOut } = nextAuth;
/**
 * Whose session this is on the testing site, whoever is being tested as. Only for the testing site's own controls
 * ("Test as", the simulated connector): a dummy account's permissions decide what it may do in the app, not whether
 * the workspace owner may leave it again. Always null in production.
 */
export async function workspaceSession() {
  const session = isTestingApp() ? await nextAuth.auth() : null;
  return session?.user?.testingOwner ? session : null;
}
/** Custom grants are read from the DB, never authorized from JWT snapshots. */
export async function auth() {
  const session = await nextAuth.auth();
  if (isTestingApp() && !session?.user?.testingOwner) return null;
  if (session?.user?.role !== Role.CUSTOM_ADMIN) return session;
  const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: {
    id: true, role: true, name: true, username: true, isActive: true, deletedAt: true,
    sessionValidAfter: true, designation: true, adminPermissions: true,
  } });
  const h = await headers();
  const path = h.get("x-account-request-path");
  const api = path?.startsWith("/api/");
  if (!user || !user.isActive || user.deletedAt || user.role !== Role.CUSTOM_ADMIN ||
      (user.sessionValidAfter && (!session.user.iat || session.user.iat * 1000 < user.sessionValidAfter.getTime()))) {
    if (api) throw new ApiError(401, "Your session is no longer valid. Please sign in again.");
    redirect("/login");
  }
  session.user.name = user.name;
  session.user.username = user.username;
  session.user.designation = user.designation;
  session.user.permissions = user.adminPermissions as AdminPermissions;
  if (!path) throw new ApiError(403, "Request authorization context is unavailable.");
  if (api) assertApiAccess(session.user, path, h.get("x-account-request-method") ?? "");
  else if (!mayEnterPage(session.user, path)) redirect("/account?unavailable=1");
  return session;
}
