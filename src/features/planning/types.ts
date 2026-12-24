export type PlanStatus =
  | "DRAFT"
  | "PENDING_RM"
  | "PENDING_ADMIN"
  | "APPROVED"
  | "RETURNED"
  | "REJECTED";

export const STATUS_LABELS: Record<PlanStatus, string> = {
  DRAFT: "Draft",
  PENDING_RM: "Pending RM",
  PENDING_ADMIN: "Pending Super Admin",
  APPROVED: "Approved",
  RETURNED: "Returned",
  REJECTED: "Rejected",
};

import type { MonthStatus } from "./planning-state";

export type PlanningMode = "PACK_SIZE" | "TOTAL_QUANTITY" | "AMOUNT" | "NBV";

export type PlanningType = "SEASONAL" | "MONTHLY" | "YEARLY" | "ADDITIONAL";

export const PLANNING_TYPE_LABELS: Record<PlanningType, string> = {
  SEASONAL: "Seasonal",
  MONTHLY: "Monthly",
  YEARLY: "Yearly",
  ADDITIONAL: "Additional Plan",
};

export interface PackSizeColumn {
  id: string;
  name: string;
}

export interface PlanLineDetail {
  planLineId: string;
  productId: string;
  productName: string;
  // Product Merge (Phase 12): operational identity for read/aggregation grouping. Equals productId/productName
  // for normal products; equals the SURVIVOR for a merged source. Raw productId is kept for editing/cell keys.
  effectiveProductId?: string;
  effectiveProductName?: string;
  technicalName: string | null;
  productActive: boolean;
  isAutoAdded?: boolean;
  isClearance?: boolean;
  clearanceQty?: number | null;
  rate: number;
  nbvPercent: number;
  /** How this line was stored (null => PACK_SIZE). */
  inputMode: PlanningMode | null;
  /** The single entered value for a non-pack mode (qty / amount / nbv), else null. */
  inputValue: number | null;
  /** packSizeId → quantity (all stored packs; totals sum every entry). */
  packs: Record<string, number>;
  /** Read-only roll-ups: Σ monthly plan qty (Live Monthly) and Σ monthly sale qty (Actual). */
  liveMonthlyQty: number;
  actualQty: number;
  /** Σ actual SALES VALUE from the uploaded Tally sheet (saleValue); not qty × rate. */
  actualAmount: number;
  /** Additional Plan request only: the approved figure this line's addition goes onto (in the request's unit; null when its stored unit cannot give it), and the month's context. */
  approved?: { current: number | null; packs: Record<string, number>; month?: { seasonTarget: number; plannedAllMonths: number; seasonSales: number; monthSales: number }; /** what other requests waiting for approval add to the same target */ pending?: number };
}

/** Additional Plan request: what it asks for, why it was sent back, and anything that stops it now. */
export interface AdditionalRequestInfo {
  dealerType: import("@/lib/additional-plan").DealerType;
  planType: import("@/lib/additional-plan").RequestPlanType;
  monthName: string | null;
  approvedAt: string | null;
  decision: { remarks: string | null; by: string; at: string } | null;
  issues: import("@/lib/additional-plan").RequestIssue[];
}

export interface PlanDealerDetail {
  planDealerId: string;
  dealerId: string;
  dealerName: string;
  dealerActive: boolean;
  /** Dealer completion: intentionally skipped ("No Plan") with an optional reason. */
  noPlan: boolean;
  noPlanReason: string | null;
  lines: PlanLineDetail[];
}

export interface PlanDetail {
  dealerTags?: import("@/lib/dealer-tags").DealerMarkerMap;
  id: string;
  seasonId: string;
  seasonName: string;
  seasonOpen: boolean;
  officerId: string;
  officerName: string;
  version: number;
  status: PlanStatus;
  isActiveVersion: boolean;
  revisionRequested: boolean;
  revisionReason: string | null;
  lastSavedAt: string;
  canEdit: boolean;
  /** Super Admin may correct this APPROVED, active plan via Admin Edit Mode (read-only flag). */
  canAdminEdit?: boolean;
  /** Configured seasonal planning mode for this workspace. */
  seasonalMode: PlanningMode;
  planningType: PlanningType;
  additional?: AdditionalRequestInfo;
  /** Seasonal version not approved yet: Additional Plan targets that will be added on top when it is approved. */
  carriedAdditions?: { dealerName: string; productName: string; mode: PlanningMode; quantity: number }[];
  versionName: string | null;
  description: string | null;
  source: string;
  packSizes: PackSizeColumn[];
  dealers: PlanDealerDetail[];
}

export interface PlanListItem {
  id: string;
  seasonId: string;
  seasonName: string;
  officerId: string;
  officerName: string;
  territory: string | null; // officer's territory from User master (relation, not stored on the plan)
  groupName: string | null; // officer's State (group), from the relation
  planningType: PlanningType;
  planningMode: PlanningMode;
  versionName: string | null;
  source: string;
  version: number;
  status: PlanStatus;
  lifecycleState: string;
  isActiveVersion: boolean;
  lastSavedAt: string;
  createdAt: string;
  updatedAt: string;
}

export interface InboxItem {
  planningType?: PlanningType;
  additional?: Pick<AdditionalRequestInfo, "dealerType" | "planType" | "monthName">;
  id: string;
  seasonName: string;
  officerName: string;
  version: number;
  status: PlanStatus;
  revisionRequested: boolean;
  revisionReason: string | null;
  submittedAt: string | null;
}

export interface TimelineItem {
  id: string;
  actorName: string;
  action: string;
  fromStatus: PlanStatus | null;
  toStatus: PlanStatus | null;
  remarks: string | null;
  createdAt: string;
}

export interface VersionItem {
  id: string;
  version: number;
  status: PlanStatus;
  isActiveVersion: boolean;
  approvedAt: string | null;
}

export interface MonthlyProductRow {
  planLineId: string;
  productId: string;
  productName: string;
  // Product Merge (Phase 12): operational identity for read/aggregation grouping (survivor after a merge).
  effectiveProductId?: string;
  effectiveProductName?: string;
  /** True for an Additional Product (planned monthly, not in the approved Seasonal Plan). */
  isAdditional?: boolean;
  /** True for an Auto-Added / Unplanned product created by Sales Upload. */
  isAutoAdded?: boolean;
  isClearance?: boolean;
  clearanceQty?: number | null;
  rate: number;
  nbvPercent: number;
  seasonPlanAmount?: number;
  seasonPlanNbv?: number;
  /** Approved season target expressed in the active monthly unit (qty / amount / nbv). */
  target: number;
  /** TOTAL actual sales for the WHOLE season (all months). qty for quantity modes, value for value modes. */
  seasonSaleQty?: number;
  seasonSaleValue?: number;
  /** State Product Master NBV% (from Product master, not the plan snapshot) — drives Planned NBV. */
  masterNbvPercent?: number;
  /**
   * Per-month figures in the active monthly unit. `sale` is the actual quantity (or value in
   * value modes); `saleAmount` is the actual SALES VALUE sourced from the uploaded Tally sheet
   * (MonthlyEntry.saleValue) — the authoritative Actual Amount, never recomputed from qty×rate.
   */
  monthly: Record<string, { plan: number; sale: number; saleAmount: number }>;
}

export interface MonthlyDealer {
  dealerId: string;
  dealerName: string;
  /** True for a dealer created from Monthly Planning (new dealer, pending approval). */
  isNewDealer?: boolean;
  /** Contact info (for editing a pending, monthly-created dealer). */
  contact?: { mobile: string | null; village: string | null; tehsil: string | null; district: string | null; address: string | null } | null;
  products: MonthlyProductRow[];
  /** Dealer completion for this month (first-class Monthly Plan only): No Plan is stored,
   *  Completed (≥1 monthly plan value) is derived; both absent on the legacy all-months view. */
  noPlan?: boolean;
  noPlanReason?: string | null;
  completed?: boolean;
}

export interface MonthlyData {
  planId: string;
  seasonName: string;
  monthName?: string;
  officerName?: string;
  /** Status of the MonthlyPlan being viewed (first-class Monthly Plan). Actual-sales columns show only when APPROVED. */
  status?: PlanStatus;
  canEdit: boolean;
  canAdminEdit?: boolean;
  /** Configured monthly planning mode for this workspace. */
  monthlyMode: PlanningMode;
  months: { id: string; name: string; calendarYear?: number | null; calendarMonth?: number | null; order: number; status: MonthStatus; editable: boolean }[];
  dealers: MonthlyDealer[];
  /** Full configured calendar for read-only summaries; editable months stay unchanged. */
  summaryMonths?: MonthlyData["months"];
  summaryDealers?: MonthlyDealer[];
}
