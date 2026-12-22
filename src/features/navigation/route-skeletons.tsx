"use client";

import { useContext } from "react";
import { usePathname } from "next/navigation";
import { Role } from "@prisma/client";
import { PermissionContext } from "@/features/accounts/permission-ui";
import { L, useLabelResolver } from "@/features/labels/label-ui";
import { navForRole } from "@/features/navigation/nav";
import {
  Bar, CardGridSkeleton, FormSkeleton, LoadingStatus, PageSkeleton, SegmentSkeleton, SkeletonReveal,
  TableSkeleton, TabsSkeleton, ToolbarSkeleton, type SkeletonColumn,
} from "@/components/layout/page-skeletons";

/*
 * Route loading screens (used by the loading.tsx files). Each one shows the destination's real header,
 * controls and table headings, so a click is acknowledged at once with the page the user asked for.
 * Pages reuse the same pieces for their own first load, so the shape does not change in between.
 */

const useIsOfficer = () => useContext(PermissionContext).role === Role.SALES_OFFICER;

export const RECOVERY_PLAN_COLUMNS = (officer: boolean): SkeletonColumn[] => [
  { label: "Season", width: "w-24" },
  { label: "Month", width: "w-20" },
  ...(officer ? [] : [{ label: "Sales Officer", width: "w-28" }]),
  { label: "State", width: "w-10" },
  { label: "Territory", width: "w-20" },
  { label: "Cutoff", width: "w-24" },
  { label: "Status", width: "w-16" },
  { label: "Open", width: "w-14", numeric: true },
];

export function RecoveryPlanningSkeleton({ view }: { view: "create" | "view" }) {
  const officer = useIsOfficer();
  const create = view === "create";
  return (
    <PageSkeleton
      crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Recovery Planning" }]}
      title="Recovery Planning"
      subtitle={create ? "Editable recovery plans (Draft / Returned). Import an Aging Report to create, update or replace recovery." : "Submitted, approved and historical recovery plans."}
      status="Loading recovery…"
    >
      <SegmentSkeleton items={["Create New Plan", "View Plans"]} active={create ? 0 : 1} />
      {!create && <ToolbarSkeleton widths={["w-28", "w-28", "w-28"]} />}
      <TableSkeleton serial title={create ? "Draft Plans" : undefined} columns={RECOVERY_PLAN_COLUMNS(officer)} rows={6} />
    </PageSkeleton>
  );
}

export function SalesPlanningSkeleton({ view }: { view: "create" | "view" | "additional" }) {
  const t = useLabelResolver();
  const officer = useIsOfficer();
  if (view === "additional") {
    return (
      <PageSkeleton title={t("sales_planning.additional.title")} subtitle={t("sales_planning.additional.subtitle")}
        crumbs={[{ label: t("sales_planning.additional.crumb_planning") }, { label: t("sales_planning.additional.title"), href: "/planning/sales" }, { label: t("sales_planning.additional.crumb") }]}
        status="Loading additional plans…">
        <ToolbarSkeleton widths={["w-48", "w-40", "w-32"]} />
        <TableSkeleton columns={[
          { label: "Dealer", width: "w-40" }, { label: "Product", width: "w-32" },
          { label: "Qty", width: "w-12", numeric: true }, { label: "Status", width: "w-16" },
        ]} rows={6} />
      </PageSkeleton>
    );
  }
  return (
    <PageSkeleton
      crumbs={[{ label: "Planning" }, { label: "Create/View Plans", href: "/planning/create" }, { label: "Sales Planning" }]}
      title="Sales Planning"
      subtitle={t(view === "create" ? "sales_planning.create.subtitle" : "sales_planning.view.subtitle")}
      status="Loading sales plans…"
      actions={officer ? undefined : ["w-32", "w-36"]}
    >
      <SegmentSkeleton items={["Create New Plan", "Additional Plan", "View Plans"]} active={view === "create" ? 0 : 2} />
      {!officer && <ToolbarSkeleton widths={["w-48"]} />}
      <div className="space-y-3">
        {(["Monthly", "Seasonal", "Yearly"] as const).map(section => (
          <div key={section} className="flex items-center justify-between rounded-lg border bg-background p-4">
            <div className="space-y-2"><p className="text-sm font-semibold">{section}</p><Bar className="h-3 w-40" /></div>
            <Bar className="h-3 w-14" />
          </div>
        ))}
      </div>
    </PageSkeleton>
  );
}

/** Territory Plan: header flip, tabs, filters and the product table outline. */
export function TerritoryPlanSkeleton() {
  const t = useLabelResolver();
  return (
    <div className="space-y-4" aria-busy="true">
      <div className="-mx-4 -mt-4 mb-2 border-b bg-muted/20 px-4 py-2 md:-mx-6 md:-mt-6 md:mb-4 md:px-6 md:py-3">
        <h1 className="sr-only">Territory Plan</h1>
        <SegmentSkeleton items={[t("territory.tab.modeSales"), t("territory.tab.modeRecovery")]} />
      </div>
      <TabsSkeleton items={[t("territory.tab.dealerSummary"), t("territory.tab.productPlan"), t("territory.tab.dealerPlan")]} />
      <LoadingStatus>Loading territory plan…</LoadingStatus>
      <SkeletonReveal className="space-y-3">
        <ToolbarSkeleton widths={["w-36", "w-48", "w-44", "w-28", "w-24"]} />
        <TableSkeleton columns={[
          { label: t("territory.summary.dealer"), width: "w-40" },
          ...Array.from({ length: 7 }, () => ({ label: "", width: "w-16", numeric: true })),
        ]} rows={10} />
      </SkeletonReveal>
    </div>
  );
}

export const REPORT_COLUMNS: SkeletonColumn[] = [
  { label: "Product", width: "w-32" }, { label: "Plan Qty", width: "w-12", numeric: true },
  { label: "Plan Amount", width: "w-20", numeric: true }, { label: "Actual Amount", width: "w-20", numeric: true },
  { label: "Achv % (Amt)", width: "w-10", numeric: true }, { label: "Plan NBV", width: "w-20", numeric: true },
  { label: "Actual NBV", width: "w-20", numeric: true }, { label: "Achv % (NBV)", width: "w-10", numeric: true },
];

export function ReportsSkeleton({ kind }: { kind: "sales" | "last-payment" }) {
  const t = useLabelResolver();
  if (kind === "last-payment") {
    return (
      <PageSkeleton crumbs={[{ label: t("last_payment.page.crumb") }, { label: t("last_payment.page.title") }]}
        title={t("last_payment.page.title")} subtitle={t("last_payment.page.subtitle")} status="Loading last payments…">
        <ToolbarSkeleton widths={["w-40", "w-40", "w-32"]} />
        <TableSkeleton serial columns={[
          { label: "Dealer", width: "w-40" }, { label: "Sales Officer", width: "w-28" }, { label: "State", width: "w-10" },
          { label: "Last Payment", width: "w-24" }, { label: "Amount", width: "w-20", numeric: true }, { label: "Days", width: "w-10", numeric: true },
        ]} />
      </PageSkeleton>
    );
  }
  return (
    <PageSkeleton title={<L k="nav.hub.reports" />} subtitle="Calculated live from approved plans and actual sales — nothing is stored." status="Loading reports…" actions={["w-32"]}>
      <TabsSkeleton items={["Sales Reports", "Recovery Quality Report", "Last Payment Report"]} />
      <ToolbarSkeleton widths={["w-44", "w-36"]} />
      <TableSkeleton serial columns={REPORT_COLUMNS} rows={10} />
    </PageSkeleton>
  );
}

export function DailyWorkSkeleton() {
  const t = useLabelResolver();
  return (
    <PageSkeleton crumbs={[{ label: t("daily_work.page.breadcrumb_planning") }, { label: t("daily_work.title") }]}
      title={t("daily_work.title")} subtitle={t("daily_work.page.subtitle")} status="Loading daily work…">
      <FormSkeleton fields={3} columns={3} />
      <TabsSkeleton items={["Daily Plan", "Daily Report"]} />
      <CardGridSkeleton cards={6} className="lg:grid-cols-3" />
    </PageSkeleton>
  );
}

export function PerformanceSkeleton() {
  const role = useContext(PermissionContext).role;
  const t = useLabelResolver();
  const title = t(role === Role.SALES_OFFICER ? "daily_work.performance.my_title" : role === Role.REGIONAL_MANAGER ? "daily_work.performance.team_title" : "daily_work.performance.company_title");
  return (
    <PageSkeleton crumbs={[{ label: t("daily_work.performance.breadcrumb") }, { label: title }]} title={title} status="Loading performance…">
      <TabsSkeleton items={["Performance", "Tasks", "Requests"]} />
      <CardGridSkeleton titles={["Sales Officers", "Submitted Plans", "Submitted Reports", "Average Self Rating"]} />
      <TableSkeleton serial columns={[
        { label: "Date", width: "w-20" }, { label: "Sales Officer", width: "w-28" }, { label: "State", width: "w-10" },
        { label: "Plan Submission", width: "w-20" }, { label: "Report Submission", width: "w-20" },
        { label: "Self Rating", width: "w-10" }, { label: "RM Rating", width: "w-10" }, { label: "Action", width: "w-14", numeric: true },
      ]} rows={8} />
    </PageSkeleton>
  );
}

export function CalendarSkeleton() {
  const t = useLabelResolver();
  return (
    <PageSkeleton title={t("calendar.title")} status="Loading calendar…">
      <ToolbarSkeleton widths={["w-9", "w-36", "w-9", "w-28"]} />
      <div aria-hidden="true" className="grid grid-cols-7 gap-px overflow-hidden rounded-lg border bg-border">
        {["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].map(day => (
          <div key={day} className="bg-muted/40 px-2 py-1 text-xs font-medium text-muted-foreground">{day}</div>
        ))}
        {Array.from({ length: 35 }, (_, index) => (
          <div key={index} className="h-20 space-y-1 bg-background p-2"><Bar className="h-3 w-5" />{index % 3 === 0 && <Bar className="h-3 w-3/4" />}</div>
        ))}
      </div>
    </PageSkeleton>
  );
}

export function TallySkeleton() {
  return (
    <PageSkeleton crumbs={[{ label: "Data & Integrations", labelKey: "nav.section.data_integrations" }, { label: "Tally Connection", labelKey: "nav.tally_connection" }]}
      title={<L k="nav.tally_connection" />} status="Loading Tally connection…">
      <TabsSkeleton items={["Overview", "Sales", "Daybook", "Aging", "Missing Records", "Issues"]} />
      <CardGridSkeleton titles={["Aging", "Sales", "Daybook", "Missing Records"]} />
    </PageSkeleton>
  );
}

export function CreateViewPlansSkeleton() {
  return (
    <PageSkeleton crumbs={[{ label: "Planning", labelKey: "nav.section.planning" }, { label: "Create / View Plans", labelKey: "nav.create_view_plans" }]}
      title={<L k="nav.create_view_plans" />} status="Loading planning modules…">
      <CardGridSkeleton cards={3} className="lg:grid-cols-3" />
    </PageSkeleton>
  );
}

/** Opening a plan: a form outline (header fields, then the product grid), never an empty plan. */
export function PlanFormSkeleton({ status = "Loading plan…" }: { status?: string }) {
  return (
    <div className="space-y-5" aria-busy="true">
      <div className="-mx-4 -mt-4 mb-2 space-y-2 border-b bg-muted/20 px-4 py-2 md:-mx-6 md:-mt-6 md:mb-4 md:px-6 md:py-3">
        <Bar className="h-3 w-40" />
        <h1 className="text-lg font-semibold tracking-tight md:text-2xl"><span className="sr-only">Plan</span><Bar className="h-7 w-64" /></h1>
      </div>
      <LoadingStatus>{status}</LoadingStatus>
      <SkeletonReveal className="space-y-5">
        <FormSkeleton fields={6} columns={3} />
        <TableSkeleton columns={[
          { label: "Dealer", width: "w-40" }, { label: "Product", width: "w-32" },
          { label: "Pack", width: "w-16" }, { label: "Qty", width: "w-12", numeric: true }, { label: "Amount", width: "w-20", numeric: true },
        ]} rows={8} />
      </SkeletonReveal>
    </div>
  );
}

export function HomeSkeleton() {
  return (
    <div className="space-y-5" aria-busy="true">
      <div className="space-y-2"><h1 className="sr-only">Home</h1><Bar className="h-7 w-72" /><Bar className="h-3 w-40" /></div>
      <LoadingStatus>Loading home…</LoadingStatus>
      <SkeletonReveal className="space-y-5">
        <CardGridSkeleton cards={3} className="lg:grid-cols-3" />
        <TableSkeleton title="Current Draft Plans" columns={[
          { label: "Plan Name", width: "w-40" }, { label: "Plan Type", width: "w-20" }, { label: "Plan Owner", width: "w-28" },
          { label: "Status", width: "w-16" }, { label: "Last Updated", width: "w-24" }, { label: "Continue", width: "w-16", numeric: true },
        ]} rows={5} />
      </SkeletonReveal>
    </div>
  );
}

/** Any other page: its sidebar name as the heading and a table outline. */
export function GenericPageSkeleton() {
  const pathname = usePathname();
  const t = useLabelResolver();
  const identity = useContext(PermissionContext);
  const page = navForRole(identity.role, true, identity.permissions, true)
    .flatMap(item => item.children ?? [item]).find(item => item.href === pathname);
  const segment = pathname.split("/").filter(Boolean).pop() ?? "";
  const title = page ? t(page.labelKey) : /^[a-z-]+$/.test(segment) ? segment.replace(/-/g, " ").replace(/\b\w/g, c => c.toUpperCase()) : "";
  return (
    <div className="space-y-5" aria-busy="true">
      <div className="-mx-4 -mt-4 mb-2 border-b bg-muted/20 px-4 py-2 md:-mx-6 md:-mt-6 md:mb-4 md:px-6 md:py-3">
        <h1 className="text-lg font-semibold tracking-tight md:text-2xl">{title || <><span className="sr-only">Page</span><Bar className="h-7 w-56" /></>}</h1>
      </div>
      <LoadingStatus>{title ? `Loading ${title}…` : "Loading…"}</LoadingStatus>
      <SkeletonReveal className="space-y-4">
        <ToolbarSkeleton />
        <TableSkeleton columns={[{ label: "", width: "w-40" }, { label: "", width: "w-28" }, { label: "", width: "w-24" }, { label: "", width: "w-20", numeric: true }]} rows={8} />
      </SkeletonReveal>
    </div>
  );
}
