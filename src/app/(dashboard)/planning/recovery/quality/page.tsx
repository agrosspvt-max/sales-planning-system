import { redirect } from "next/navigation";
import { recoveryReportHref } from "@/features/reports/reports-tabs";

export default function Page() {
  redirect(recoveryReportHref);
}
