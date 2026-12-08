import { auth } from "@/auth";
import { can } from "@/lib/rbac";
import { RecoveryQualityPage } from "@/features/recovery/quality-page";
import { ReportsPage } from "@/features/reports/reports-page";
import { ReportsTabs } from "@/features/reports/reports-tabs";

export default async function Page({ searchParams }: { searchParams: Promise<{ view?: string }> }) {
  const [session, { view }] = await Promise.all([auth(), searchParams]);
  const user = session?.user;
  const canReadRecovery = !!user && can(user.role, "recoveryPlanning", "read", user.permissions);
  if (!canReadRecovery) return <ReportsPage />;

  const recovery = view === "recovery-quality";
  const navigation = <ReportsTabs recovery={recovery} />;
  return recovery ? <RecoveryQualityPage navigation={navigation} /> : <ReportsPage navigation={navigation} />;
}
