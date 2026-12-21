import { auth } from "@/auth";
import { LastPaymentReportPage } from "@/features/reports/last-payment-report-page";
import { ReportsTabs } from "@/features/reports/reports-tabs";

export default async function Page() {
  const session = await auth();
  return <LastPaymentReportPage navigation={session?.user && <ReportsTabs user={session.user} active="/reports/last-payment" />} />;
}
