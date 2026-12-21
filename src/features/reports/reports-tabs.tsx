import Link from "next/link";
import { mayEnterPage, type PermissionIdentity } from "@/features/accounts/permissions";
import { can } from "@/lib/rbac";
import { L } from "@/features/labels/label-ui";
import type { LabelKey } from "@/features/labels/labels";
import { cn } from "@/lib/utils";

export const recoveryReportHref = "/reports?view=recovery-quality";

export function ReportsTabs({ active, user }: { active: string; user: PermissionIdentity }) {
  const reports = mayEnterPage(user, "/reports");
  const tabs: { href: string; labelKey: LabelKey; visible: boolean }[] = [
    { href: "/reports", labelKey: "nav.sales_reports", visible: reports },
    { href: recoveryReportHref, labelKey: "nav.recovery_quality_report", visible: reports && can(user.role, "recoveryPlanning", "read", user.permissions) },
    { href: "/reports/last-payment", labelKey: "last_payment.page.title", visible: mayEnterPage(user, "/reports/last-payment") },
  ];

  return <nav aria-label="Report views" className="inline-flex flex-wrap gap-0.5 rounded-md border bg-background p-0.5 text-sm">
    {tabs.filter(tab => tab.visible).map(tab => (
      <Link key={tab.href} href={tab.href} aria-current={active === tab.href ? "page" : undefined}
        className={cn("rounded px-3 py-1.5 font-medium", active === tab.href ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground")}>
        <L k={tab.labelKey} />
      </Link>
    ))}
  </nav>;
}
