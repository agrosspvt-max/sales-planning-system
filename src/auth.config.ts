import type { NextAuthConfig } from "next-auth";
import type { Role } from "@prisma/client";

/**
 * Edge-safe auth configuration shared between middleware and the full server
 * instance. It must NOT import Node-only modules (bcrypt, Prisma). The
 * credentials provider (which needs those) is added only in `src/auth.ts`.
 */
export const authConfig = {
  pages: {
    signIn: "/login",
  },
  session: { strategy: "jwt" },
  providers: [],
  callbacks: {
    authorized({ auth, request: { nextUrl } }) {
      if (nextUrl.pathname.startsWith("/api/")) return true; // APIs retain their JSON auth/error handling.
      // Only sessions opened from production by the workspace owner count on the testing site.
      const isLoggedIn = !!auth?.user && (process.env.APP_ENV !== "testing" || auth.user.testingOwner === true);
      const isOnLogin = nextUrl.pathname.startsWith("/login");

      // The testing site's door: its handler checks the signed note from production, and is a 404 anywhere else.
      if (nextUrl.pathname === "/testing-access") return true;

      if (isOnLogin) {
        if (auth?.user?.role === "CUSTOM_ADMIN") return true; // A DB-revoked JWT must be able to reach login.
        if (isLoggedIn) return Response.redirect(new URL("/dashboard", nextUrl));
        return true;
      }
      return isLoggedIn;
    },
    jwt({ token, user, account }) {
      if (user) {
        token.id = user.id as string;
        token.role = user.role;
        token.username = user.username;
        token.authenticationMethod = account?.provider;
        token.testingOwner = account?.provider === "testing";
      }
      return token;
    },
    session({ session, token }) {
      if (session.user) {
        session.user.id = token.id as string;
        session.user.role = token.role as Role;
        session.user.username = token.username as string;
        // Expose the JWT issued-at so requireAuth can invalidate sessions minted before a
        // password change / deactivation (User.sessionValidAfter).
        session.user.iat = token.iat as number | undefined;
        session.user.testingOwner = token.testingOwner === true;
        session.user.authenticationMethod = token.authenticationMethod as string | undefined;
      }
      return session;
    },
  },
} satisfies NextAuthConfig;
