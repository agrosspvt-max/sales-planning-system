import { auth } from "@/auth";
import { can } from "@/lib/rbac";
import { RecoveryQualityPage } from "@/features/recovery/quality-page";
import { ReportsPage } from "@/features/reports/reports-page";
import { ReportsTabs, recoveryReportHref } from "@/features/reports/reports-tabs";

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [session, { view }] = await Promise.all([auth(), searchParams]);
  const user = session?.user;
  const canReadRecovery = !!user && can(user.role, "recoveryPlanning", "read", user.permissions);
  if (!user) return <ReportsPage />;

  const recovery = canReadRecovery && view === "recovery-quality";
  const navigation = <ReportsTabs user={user} active={recovery ? recoveryReportHref : "/reports"} />;
  return recovery ? <RecoveryQualityPage navigation={navigation} /> : <ReportsPage navigation={navigation} />;
}
