import { Suspense } from "react";
import { redirect } from "next/navigation";
import { auth } from "@/auth";
import { AppShell } from "@/components/layout/app-shell";
import { NavHistoryProvider } from "@/features/navigation/history";
import { getCalendarEnabled } from "@/lib/recovery-config";
import { isAccountOwner } from "@/features/accounts/service.server";
import { isTestingApp, siteUrl } from "@/features/testing/environment";
import { handoffSecret } from "@/features/testing/handoff";
import { OWNER_ID } from "@/features/testing/access.server";
import { isBuilding } from "@/features/testing/building.server";

export default async function DashboardLayout({ children }: { children: React.ReactNode }) {
  const session = await auth();
  if (!session?.user) redirect("/login");
  const calendarEnabled = await getCalendarEnabled();
  const accountOwner = await isAccountOwner(session.user.id, session.user.role);

  return (
    <AppShell
      user={{
        name: session.user.name ?? session.user.username,
        username: session.user.username,
        role: session.user.role,
        designation: session.user.designation,
        permissions: session.user.permissions,
        accountOwner,
        opensTesting: accountOwner && session.user.authenticationMethod === "credentials" && !!siteUrl(process.env.TESTING_WORKSPACE_URL) && !!handoffSecret(process.env.TESTING_HANDOFF_SECRET),
      }}
      calendarEnabled={calendarEnabled}
      testing={isTestingApp() ? { productionUrl: siteUrl(process.env.PRODUCTION_APP_URL), userId: session.user.id, ownerId: OWNER_ID, building: await isBuilding() } : undefined}
    >
      {/* Centralized navigation history — records the real journey so Back is history-aware. */}
      <Suspense fallback={null}>
        <NavHistoryProvider key={session.user.id + ":" + session.user.role} owner={session.user.id + ":" + session.user.role}>{children}</NavHistoryProvider>
      </Suspense>
    </AppShell>
  );
}
