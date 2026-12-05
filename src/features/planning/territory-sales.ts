type PlanCandidate = { id: string; status: string; isActiveVersion: boolean; version: number };

export function compareSalesPlans(a: PlanCandidate, b: PlanCandidate) {
  const activeApproved = (p: PlanCandidate) => Number(p.status === "APPROVED" && p.isActiveVersion);
  return activeApproved(b) - activeApproved(a) || b.version - a.version || a.id.localeCompare(b.id);
}

/**
 * Territory Plan status of a DEALER comes only from seasonal plans (never from monthly plans). `bucket` is the
 * dealer's seasonal bucket: "approved" when it belongs to an approved seasonal plan, else the submitted/draft
 * seasonal plan holding it, else null (in no seasonal plan). Unplanned adds every dealer that is not approved.
 */
export function includesTerritorySale(
  bucket: "approved" | "submitted" | "draft" | null,
  selected: ReadonlySet<string>,
  includeUnplanned: boolean,
) {
  return (
    (bucket !== null && selected.has(bucket)) ||
    (includeUnplanned && bucket !== "approved")
  );
}

type MemberLine = { isAdditional?: boolean | null; isAutoAdded?: boolean | null };
type MemberPlanDealer = { noPlan?: boolean | null; fromMonthlyPlan?: boolean | null; lines: MemberLine[] };

/**
 * A dealer is IN a seasonal plan when it holds at least one genuine seasonal product there: the dealer is not
 * marked No Plan, was not added from Monthly Planning, and has a line that is neither Additional nor Auto Added.
 * This is the same test the Product Plan "Plan View" uses for its Planned / Unplanned rows.
 */
export function isSeasonalPlanMember(pd: MemberPlanDealer): boolean {
  return !pd.noPlan && !pd.fromMonthlyPlan && pd.lines.some((line) => !line.isAdditional && !line.isAutoAdded);
}

type SeasonBucket = "approved" | "submitted" | "draft";
const RANK: Record<SeasonBucket, number> = { approved: 0, submitted: 1, draft: 2 };

/**
 * Seasonal bucket per dealer from the representative seasonal plans (one per officer per bucket). Only plans of
 * the dealer's CURRENT owner count, and only genuine membership (`isSeasonalPlanMember`). When a dealer is in
 * several (e.g. an approved version and a newer draft), the best status wins: approved, then submitted, then draft.
 */
export function seasonalBucketByDealer<P extends MemberPlanDealer & { seasonPlanId: string; dealer: { id: string } }>(
  planDealers: readonly P[],
  bucketOfRepPlan: ReadonlyMap<string, SeasonBucket>,
  ownedByPlanOfficer: (pd: P) => boolean,
): Map<string, SeasonBucket> {
  const out = new Map<string, SeasonBucket>();
  for (const pd of planDealers) {
    const bucket = bucketOfRepPlan.get(pd.seasonPlanId);
    if (!bucket || !ownedByPlanOfficer(pd) || !isSeasonalPlanMember(pd)) continue;
    const current = out.get(pd.dealer.id);
    if (!current || RANK[bucket] < RANK[current]) out.set(pd.dealer.id, bucket);
  }
  return out;
}
