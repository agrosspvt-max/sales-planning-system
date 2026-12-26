"use client";

import { useViewState } from "@/features/navigation/history";
import { isAdministrativeRole } from "@/features/accounts/permissions";


import { useState } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { Role } from "@prisma/client";
import { CalendarClock } from "lucide-react";
import { api } from "@/lib/api-client";
import { cn } from "@/lib/utils";
import { Skeleton } from "@/components/ui/skeleton";
import { Button } from "@/components/ui/button";
import { PLANNING_TYPE_LABELS } from "./types";
import { StatusBadge } from "./status-badge";
import { PlanActions } from "./plan-actions";
import { AdditionalRequestView } from "./additional-request-view";
import { CarriedAdditionsNotice } from "./additional-plan-warnings";
import { PlanGrid } from "./plan-grid";
import { ProductPlan } from "./product-plan";
import { DealerSummaryView } from "./dealer-summary-view";
import { PlanHistory } from "./plan-history";
import { PlanEditProvider } from "./plan-edit-context";
import { SelectMonthlyPlanDialog } from "./select-monthly-plan";
import { WorkspaceHeader } from "@/components/layout/workspace-header";
import type { PlanDetail } from "./types";

// Seasonal Draft workspace tabs (Section: no Monthly / Workbook here — Monthly Planning is a
// separate post-approval workflow). Dealer Plan is the only editable page; Product Plan and
// Dealer Summary are read-only and update live from the shared edit context.
type Tab = "dealer" | "product" | "dealer-summary" | "history";

function mapParamTab(raw: string | null): Tab {
  switch (raw) {
    case "product":
    case "summary":
      return "product";
    case "dealer-summary":
      return "dealer-summary";
    case "history":
      return "history";
    default:
      return "dealer"; // grid / monthly / workbook / unknown → Dealer Plan
  }
}

export function PlanWorkspace({
  planId,
  role,
  userId,
}: {
  planId: string;
  role: Role;
  userId: string;
}) {
  const searchParams = useSearchParams();
  const [tab, setTab] = useViewState<Tab>("plan-workspace.tab", mapParamTab(searchParams.get("tab")), "step");
  const [monthlyOpen, setMonthlyOpen] = useState(false);
  const { data: detail, isLoading, error: loadError } = useQuery<PlanDetail>({
    queryKey: ["plan", planId],
    queryFn: () => api.get(`/api/planning/season-plans/${planId}`),
  });

  if ((loadError as { status?: number } | null)?.status === 404) {
    return <p role="alert" className="p-4 text-sm text-muted-foreground">{(loadError as Error).message}</p>;
  }
  if (isLoading || !detail) return <Skeleton className="h-64 w-full" />;

  const isYearly = detail.planningType === "YEARLY";
  // Approvals, notifications and the request list all open an Additional Plan request here.
  if (detail.additional) return <AdditionalRequestView detail={detail} role={role} userId={userId} />;
  const dealerLabel = isYearly ? "Yearly Target" : "Dealer Plan";
  const tabs: { key: Tab; label: string }[] = [
    { key: "dealer", label: dealerLabel },
    { key: "product", label: "Product Plan" },
    { key: "dealer-summary", label: "Dealer Summary" },
    { key: "history", label: "History" },
  ];

  // Actions shared by the desktop header and the mobile-only actions row (one source of truth).
  const workspaceActions = (
    <>
      {/* Monthly Planning is a separate, post-approval lifecycle. Opens a "Select
          Monthly Plan" dialog (Draft / Approved) → first-class Monthly Plan. */}
      {detail.status === "APPROVED" && detail.isActiveVersion && detail.planningType !== "YEARLY" && (
        <Button variant="outline" onClick={() => setMonthlyOpen(true)}>
          <CalendarClock className="h-4 w-4" /> Monthly Planning
        </Button>
      )}
      <PlanActions detail={detail} role={role} userId={userId} />
    </>
  );

  return (
    // Dealer grid tab: the ROOT is the single scroll region (definite viewport height, both axes). The upper
    // section scrolls fully off the top; only the dealer table's own sticky header/first column pin against
    // this scroller. Other tabs flow normally in the page.
    <div data-planning-scroll className={cn(tab !== "history" ? "h-[calc(100dvh-5.5rem-var(--test-bar,0px))] space-y-4 overflow-auto md:h-[calc(100dvh-6.5rem-var(--test-bar,0px))]" : "space-y-4")}>
      {/* Upper section — on the grid tab it is `sticky left-0` ONLY, so it never drifts sideways with the
          wide table yet still scrolls completely off the top vertically (nothing stays pinned to the top). */}
      <div className={cn("space-y-4", tab !== "history" && "sticky left-0 z-10 bg-background")}>
      {/* One slim row: Back · Officer · status · actions · ⓘ (season, plan type, version…). */}
      <WorkspaceHeader
        backTo={detail.status === "APPROVED" ? "/planning/sales/plans" : "/planning/sales"}
        kind="Sales Planning"
        title={detail.officerName}
        status={<StatusBadge status={detail.status} />}
        actions={<div className="hidden flex-wrap items-center gap-2 sm:flex">{workspaceActions}</div>}
        infoTitle="Plan details"
        details={[
          { label: "Sales officer", value: detail.officerName },
          { label: "Season", value: `${detail.seasonName}${detail.seasonOpen ? "" : " (closed)"}` },
          { label: "Planning type", value: PLANNING_TYPE_LABELS[detail.planningType] },
          { label: "Version", value: `v${detail.version}${detail.versionName ? ` · ${detail.versionName}` : ""}${detail.isActiveVersion ? " (active)" : ""}` },
          { label: "Status", value: <StatusBadge status={detail.status} /> },
          ...(detail.source === "IMPORT" ? [{ label: "Source", value: "Imported" }] : []),
        ]}
      />
      {/* Mobile-only actions row (kept out of the slim context bar): Save / Submit / Monthly Planning. */}
      <div className="flex flex-wrap items-center gap-2 sm:hidden">{workspaceActions}</div>

      {(detail.status === "RETURNED" || detail.status === "REJECTED") && (
        <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
          This plan was {detail.status === "RETURNED" ? "returned" : "rejected"}. See the History
          tab for remarks, make changes, and submit again.
        </div>
      )}
      <CarriedAdditionsNotice carried={detail.carriedAdditions} />
      {detail.revisionRequested && (
        <div className="rounded-md border border-info/40 bg-info/10 p-3 text-sm">
          A revision has been requested{detail.revisionReason ? `: “${detail.revisionReason}”` : "."}
          {isAdministrativeRole(role) && " Authorize it to open a new editable version."}
        </div>
      )}

      <div className="flex gap-1 border-b">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => setTab(t.key)}
            className={cn(
              "border-b-2 px-3 py-2 text-sm font-medium transition-colors",
              tab === t.key
                ? "border-primary text-foreground"
                : "border-transparent text-muted-foreground hover:text-foreground",
            )}
          >
            {t.label}
          </button>
        ))}
      </div>
      </div>

      {/* One provider wraps all views so Dealer Plan edits recompute Product Plan / Dealer
          Summary instantly, and switching tabs never loses in-progress edits. */}
      <PlanEditProvider detail={detail}>
        <div className={tab === "dealer" ? "" : "hidden"}>
          <PlanGrid />
        </div>
        {tab === "product" && <ProductPlan />}
        {tab === "dealer-summary" && <DealerSummaryView />}
      </PlanEditProvider>
      {tab === "history" && <PlanHistory planId={planId} />}

      <SelectMonthlyPlanDialog seasonPlanId={planId} open={monthlyOpen} onOpenChange={setMonthlyOpen} />
    </div>
  );
}
