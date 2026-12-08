import Link from "next/link";
import { cn } from "@/lib/utils";

export const recoveryReportHref = "/reports?view=recovery-quality";

export function ReportsTabs({ recovery }: { recovery: boolean }) {
  const tabClass = (selected: boolean) => cn(
    "rounded px-3 py-1.5 font-medium",
    selected ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
  );

  return <nav aria-label="Report views" className="inline-flex flex-wrap gap-0.5 rounded-md border bg-background p-0.5 text-sm">
    <Link href="/reports" aria-current={!recovery ? "page" : undefined} className={tabClass(!recovery)}>Sales Reports</Link>
    <Link href={recoveryReportHref} aria-current={recovery ? "page" : undefined} className={tabClass(recovery)}>Recovery Quality Report</Link>
  </nav>;
}
