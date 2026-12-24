"use client";
import { useLabels } from "@/features/party-planning/party-labels";
import type { DealerType, RequestPlanType } from "@/lib/additional-plan";

const TYPE_LABELS = {
  NEW: "sales_planning.additional.type.new", EXISTING: "sales_planning.additional.type.existing",
  SEASONAL: "sales_planning.additional.plan.seasonal", MONTHLY: "sales_planning.additional.plan.monthly", BOTH: "sales_planning.additional.plan.both",
  crumb: "sales_planning.additional.crumb",
} as const;

export function useRequestTypeLabels() {
  return useLabels(TYPE_LABELS);
}

/** "Additional Plan · Existing Dealer · Monthly Plan · December" */
export function AdditionalRequestName({ request, withKind = true }: { request?: { dealerType: DealerType; planType: RequestPlanType; monthName: string | null }; withKind?: boolean }) {
  const L = useRequestTypeLabels();
  return <>{[withKind ? L.crumb : null, request && L[request.dealerType], request && L[request.planType], request?.monthName].filter(Boolean).join(" · ")}</>;
}
