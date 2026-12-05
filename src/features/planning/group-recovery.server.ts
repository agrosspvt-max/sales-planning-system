import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import "server-only";

import { SEASON_MONTH_ORDER, calendarRows } from "@/lib/season-calendar";
import { Role, type Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { daybookSyncEnabled } from "@/features/tally/rollout";
import { territoryScope } from "./territory-access";
import { ApiError, type AuthContext } from "@/lib/http";
import { BUSINESS_WEEK_COUNT, businessWeekOfMonth } from "@/features/recovery/service.server";
import { bucketOfStatus, type StatusBucket, type OfficerRef, type GroupOfficerBreakdown } from "@/features/planning/group-plan.server";
import type { RecoveryCalcDealer } from "@/features/recovery/recovery-calc";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { getCurrentOwnerByDealer } from "@/lib/scope";
import { isCurrentlyOwnedBy } from "@/lib/dealer-ownership";
import { loadEffectiveProduct } from "@/features/products/merge.server";
import { isExcludedSalesProduct } from "@/lib/sales-reporting-products";
import { isSeasonalPlanMember } from "./territory-sales";

function num(d: unknown): number {
  return typeof d === "object" && d !== null ? Number(d.toString()) : Number(d);
}

/**
 * Territory (Group) Recovery — READ-ONLY analytics. It aggregates the EXISTING Recovery Plans of every
 * Sales Officer in a group for ONE season-month, summing each officer's dealers into an officer row. The
 * per-dealer numbers are the SAME stored recovery figures the per-officer Recovery table uses; the
 * roll-up (Month/Week totals, Recovery %) is computed by the SHARED `recovery-calc` module — no
 * recovery calculation is duplicated. It never writes.
 *
 * Recovery reports one month at a time. Approved uses dealer membership in the approved seasonal plan.
 * Submitted and Draft continue using the Recovery plan's status.
 */

export interface TerritoryRecoveryDealer extends RecoveryCalcDealer {
  dealerName: string;
}
export interface RecoveryOfficerRow {
  officerId: string;
  officerName: string;
  bucket: StatusBucket | "unplanned";
  status: string;
  recoveryPlanId: string;
  dealers: TerritoryRecoveryDealer[];
}
export interface GroupRecovery {
  groupName: string;
  seasonName: string;
  monthName: string;
  seasonMonthId: string;
  weekCount: number;
  months: { id: string; name: string; order: number; calendarMonth?: number | null; calendarYear?: number | null }[];
  filter: { buckets: StatusBucket[]; seasonMonthId: string; includeUnplanned: boolean };
  officers: GroupOfficerBreakdown;
  rows: RecoveryOfficerRow[];
}

type PlanDealerRow = {
  dealerId: string;
  dealer: { name: string };
  outstanding: unknown;
  overdue: unknown;
  due: unknown;
  running: unknown;
  outstandingTillDate: unknown;
  runningTillDate: unknown;
  srCr: unknown;
  liveRecovery: unknown;
  monthRecoveryPlan: unknown;
  monthRunningRecovery: unknown;
  weekPlans: { weekNo: number; weekRecoveryPlan: unknown; weekRunningRecovery: unknown }[];
};

export async function getGroupRecovery(ctx: AuthContext, groupId: string, seasonId: string, seasonMonthId: string, bucketsIn: StatusBucket[], officerId?: string, unplanned = false): Promise<GroupRecovery> {
  // Admin: any state. Regional Manager: own state. Sales Officer: own state, own figures only.
  officerId = territoryScope(ctx, groupId).officerId ?? officerId;
  // Recovery for dealers without a Recovery plan comes from the Tally Daybook sync (receipts and SR/CR per
  // dealer and month). Without it, Territory Recovery shows planned recovery only.
  const daybook = daybookSyncEnabled();
  const includeUnplanned = unplanned && daybook;
  const buckets = bucketsIn.length || includeUnplanned ? bucketsIn : (["approved"] as StatusBucket[]);
  const selected = new Set(buckets);

  const [group, season] = (await Promise.all([
    prisma.userGroup.findUnique({ where: { id: groupId }, select: { name: true } }),
    prisma.season.findUnique({ where: inOpenPlanningPeriod("season", { id: seasonId }), select: { name: true, year: true, months: { where: { status: "OPEN" }, orderBy: SEASON_MONTH_ORDER, select: { id: true, name: true, order: true, calendarMonth: true, calendarYear: true } } } }),
  ])) as [{ name: string } | null, { name: string; year: number; months: { id: string; name: string; order: number; calendarMonth?: number | null; calendarYear?: number | null }[] } | null];
  if (!group) throw new ApiError(404, "Group not found");
  if (!season) throw new ApiError(404, "Season not found");
  const month = season.months.find((m) => m.id === seasonMonthId) ?? season.months[0];
  const monthId = month?.id ?? "";
  const base = { groupName: group.name, seasonName: `${season.name} ${season.year}`, monthName: month?.name ?? "", seasonMonthId: monthId, weekCount: BUSINESS_WEEK_COUNT, months: calendarRows(season.months), filter: { buckets, seasonMonthId: monthId, includeUnplanned } };

  // Contributors = the group's Sales Officers PLUS its Regional Manager (a contributor to the state's
  // territory). The groupId constraint prevents any cross-group access.
  const officers = (await prisma.user.findMany({
    where: { groupId, role: { in: [Role.SALES_OFFICER, Role.REGIONAL_MANAGER] }, isActive: true, ...(officerId ? { id: officerId } : {}) },
    orderBy: { name: "asc" },
    select: { id: true, name: true },
  })) as OfficerRef[];
  const officerName = new Map(officers.map((o) => [o.id, o.name] as const));

  const emptyOfficers = (): GroupOfficerBreakdown => ({
    total: officers.length,
    includedCount: 0,
    byBucket: { approved: [], submitted: [], draft: [] },
    excluded: officers.map((o) => ({ name: o.name, reason: "No recovery plan in the selected states" })),
  });
  if (officers.length === 0 || !monthId) return { ...base, officers: emptyOfficers(), rows: [] };

  // ONE batched query: every officer's recovery plan for this month (all statuses), with dealers + weeks.
  const plans = (await prisma.recoveryPlan.findMany({
    where: inOpenPlanningPeriod("recoveryPlan", { seasonMonthId: monthId, officerId: { in: officers.map((o) => o.id) }, lifecycleState: "ACTIVE" }),
    select: {
      id: true,
      officerId: true,
      status: true,
      dealers: {
        // Territory Recovery planning excludes Defaulters (blocked from planning). Per-officer recovery
        // history/detail (getRecoveryPlan) keeps them, so operational recovery is unaffected.
        where: { dealer: { isActive: true, status: { not: "DEFAULTER" } } },
        orderBy: { dealer: { name: "asc" } },
        select: {
          dealerId: true,
          dealer: { select: { name: true } },
          outstanding: true, overdue: true, due: true, running: true,
          outstandingTillDate: true, runningTillDate: true, srCr: true, liveRecovery: true,
          monthRecoveryPlan: true, monthRunningRecovery: true,
          weekPlans: { select: { weekNo: true, weekRecoveryPlan: true, weekRunningRecovery: true } },
        },
      },
    },
  })) as { id: string; officerId: string; status: string; dealers: PlanDealerRow[] }[];

  const approvedSeasonalDealers = new Set<string>();
  if (selected.has("approved") || includeUnplanned) {
    const [seasonalDealers, eff] = await Promise.all([
      prisma.planDealer.findMany({
        where: {
          noPlan: false, fromMonthlyPlan: false,
          seasonPlan: inOpenPlanningPeriod<Prisma.SeasonPlanWhereInput>("seasonPlan", {
            seasonId, officerId: { in: [...officerName.keys()] }, status: "APPROVED", planningType: "SEASONAL", lifecycleState: "ACTIVE",
          }),
          dealer: { isActive: true, deletedAt: null, status: { not: "DEFAULTER" } },
          lines: { some: { isAdditional: false, isAutoAdded: false } },
        },
        select: { dealerId: true, noPlan: true, fromMonthlyPlan: true, seasonPlan: { select: { officerId: true } },
          lines: { select: { isAdditional: true, isAutoAdded: true, productId: true, product: { select: { name: true } } } },
        },
      }),
      loadEffectiveProduct(),
    ]);
    const owners = await getCurrentOwnerByDealer(seasonalDealers.map(row => row.dealerId));
    for (const row of seasonalDealers) {
      if (!isCurrentlyOwnedBy(owners.get(row.dealerId), row.seasonPlan.officerId)) continue;
      const lines = row.lines.filter(line => !isExcludedSalesProduct(line.product.name) &&
        !isExcludedSalesProduct(eff.meta(eff.effId(line.productId))?.name ?? ""));
      if (isSeasonalPlanMember({ ...row, lines })) approvedSeasonalDealers.add(row.dealerId);
    }
  }

  function dealerBucket(dealerId: string, recoveryBucket: StatusBucket | null): RecoveryOfficerRow["bucket"] | null {
    const approved = approvedSeasonalDealers.has(dealerId);
    if (approved && selected.has("approved")) return "approved";
    if (recoveryBucket && recoveryBucket !== "approved" && selected.has(recoveryBucket)) return recoveryBucket;
    return includeUnplanned && !approved ? "unplanned" : null;
  }

  const currentOwnerByDealer = await getCurrentOwnerByDealer(plans.flatMap(p => p.dealers.map(d => d.dealerId)));
  const included = plans.flatMap(plan => {
    const byBucket = new Map<RecoveryOfficerRow["bucket"], PlanDealerRow[]>();
    for (const dealer of plan.dealers) {
      if (!isCurrentlyOwnedBy(currentOwnerByDealer.get(dealer.dealerId), plan.officerId)) continue;
      const bucket = dealerBucket(dealer.dealerId, bucketOfStatus(plan.status));
      if (!bucket) continue;
      const rows = byBucket.get(bucket) ?? [];
      rows.push(dealer);
      byBucket.set(bucket, rows);
    }
    return [...byBucket].map(([bucket, dealers]) => ({ ...plan, bucket, dealers }));
  });

  // dueByWeek per (planId, dealerId): from each included plan's LATEST aging snapshot's DUE bills.
  const dueByWeek = new Map<string, Record<number, number>>(); // key `${planId}:${dealerId}`
  if (included.length > 0) {
    const snaps = (await prisma.agingSnapshot.findMany({
      where: { recoveryPlanId: { in: included.map((p) => p.id) } },
      orderBy: [{ weekNo: "desc" }],
      select: { id: true, recoveryPlanId: true },
    })) as { id: string; recoveryPlanId: string }[];
    const latestSnapByPlan = new Map<string, string>(); // planId -> latest snapshot id (first seen = highest weekNo)
    const planBySnap = new Map<string, string>();
    for (const s of snaps) if (!latestSnapByPlan.has(s.recoveryPlanId)) { latestSnapByPlan.set(s.recoveryPlanId, s.id); planBySnap.set(s.id, s.recoveryPlanId); }
    const latestSnapIds = [...latestSnapByPlan.values()];
    if (latestSnapIds.length > 0) {
      const bills = (await prisma.agingSnapshotBill.findMany({
        where: { snapshotId: { in: latestSnapIds }, bucket: "DUE" },
        select: { snapshotId: true, dealerId: true, dueDate: true, amount: true },
      })) as { snapshotId: string; dealerId: string; dueDate: Date | null; amount: unknown }[];
      for (const b of bills) {
        if (!b.dueDate) continue;
        const planId = planBySnap.get(b.snapshotId);
        if (!planId) continue;
        const wk = businessWeekOfMonth(b.dueDate);
        const key = `${planId}:${b.dealerId}`;
        const rec = dueByWeek.get(key) ?? { 1: 0, 2: 0, 3: 0, 4: 0 };
        rec[wk] += num(b.amount);
        dueByWeek.set(key, rec);
      }
    }
  }

  const rows: RecoveryOfficerRow[] = included.map<RecoveryOfficerRow>((p) => {
    const dealers: TerritoryRecoveryDealer[] = p.dealers.map((d) => {
      const overdue = num(d.overdue);
      const due = num(d.due);
      const srCr = num(d.srCr ?? 0);
      const liveRecovery = num(d.liveRecovery ?? 0);
      const weeks: Record<number, { weekRecoveryPlan: number; weekRunningRecovery: number }> = {};
      const includePlan = p.bucket !== "unplanned";
      if (includePlan) for (const w of d.weekPlans) weeks[w.weekNo] = { weekRecoveryPlan: num(w.weekRecoveryPlan ?? 0), weekRunningRecovery: num(w.weekRunningRecovery ?? 0) };
      return {
        dealerId: d.dealerId,
        dealerName: d.dealer.name,
        outstanding: num(d.outstanding),
        overdue,
        due,
        running: num(d.running),
        outstandingTillDate: num(d.outstandingTillDate ?? d.outstanding),
        runningTillDate: num(d.runningTillDate ?? d.running),
        srCr,
        liveRecovery,
        // Same derived formula as the per-officer Recovery table (service.server.ts): Live + SR/CR − (Due + Overdue).
        actualRunningRecovery: liveRecovery + srCr - (due + overdue),
        monthRecoveryPlan: includePlan ? num(d.monthRecoveryPlan ?? 0) : 0,
        monthRunningRecovery: includePlan ? num(d.monthRunningRecovery ?? 0) : 0,
        weeks,
        dueByWeek: dueByWeek.get(`${p.id}:${d.dealerId}`) ?? { 1: 0, 2: 0, 3: 0, 4: 0 },
      };
    });
    return {
      officerId: p.officerId,
      officerName: officerName.get(p.officerId) ?? p.officerId,
      bucket: p.bucket,
      status: p.status,
      recoveryPlanId: p.id,
      dealers,
    };
  }).sort((a, b) => a.officerName.localeCompare(b.officerName));

  const unplannedOfficers = new Set(rows.filter(row => row.bucket === "unplanned").map(row => row.officerId));
  if (daybook && (selected.has("approved") || includeUnplanned) && month?.calendarYear && month.calendarMonth) {
    const monthKey = `${month.calendarYear}-${String(month.calendarMonth).padStart(2, "0")}`;
    const actuals = await prisma.tallyDaybookDealerMonth.findMany({
      where: { monthKey, dealer: { isActive: true, deletedAt: null, status: { not: "DEFAULTER" } } },
      select: { dealerId: true, dealer: { select: { name: true } }, liveRecovery: true, srCr: true },
    });
    const owners = await getCurrentOwnerByDealer(actuals.map((row) => row.dealerId));
    const includedDealers = new Set(rows.flatMap((row) => row.dealers.map((dealer) => dealer.dealerId)));
    for (const actual of actuals) {
      const owner = owners.get(actual.dealerId);
      if (!owner || !officerName.has(owner) || includedDealers.has(actual.dealerId)) continue;
      const bucket = dealerBucket(actual.dealerId, null);
      if (!bucket) continue;
      let row = rows.find(candidate => candidate.officerId === owner && candidate.bucket === bucket);
      if (!row) {
        row = { officerId: owner, officerName: officerName.get(owner)!, bucket,
          status: bucket === "approved" ? "APPROVED" : "UNPLANNED", recoveryPlanId: "", dealers: [] };
        rows.push(row);
      }
      const liveRecovery = num(actual.liveRecovery), srCr = num(actual.srCr);
      row.dealers.push({
        dealerId: actual.dealerId, dealerName: actual.dealer.name,
        outstanding: 0, outstandingTillDate: 0, overdue: 0, due: 0, running: 0, runningTillDate: 0,
        srCr, liveRecovery, actualRunningRecovery: liveRecovery + srCr,
        monthRecoveryPlan: 0, monthRunningRecovery: 0, weeks: {}, dueByWeek: {},
      });
      includedDealers.add(actual.dealerId);
      if (bucket === "unplanned") unplannedOfficers.add(owner);
    }
    rows.sort((a, b) => a.officerName.localeCompare(b.officerName));
  }

  // DISPLAY-only: alias-preferred dealer names for the Territory Recovery dealer rows (identity stays the id).
  const recoveryDealerIds = new Set<string>();
  for (const r of rows) for (const d of r.dealers) recoveryDealerIds.add(d.dealerId);
  const recoveryAliasNames = await loadDealerAliasNameMap([...recoveryDealerIds]);
  if (recoveryAliasNames.size > 0) {
    for (const r of rows) for (const d of r.dealers) { const a = recoveryAliasNames.get(d.dealerId); if (a) d.dealerName = a; }
  }

  // Officer breakdown — same shape/logic as Territory Product Plan (buckets from the included rows).
  const byBucketSets: Record<StatusBucket, Set<string>> = { approved: new Set(), submitted: new Set(), draft: new Set() };
  for (const r of rows) if (r.bucket !== "unplanned") byBucketSets[r.bucket].add(r.officerId);
  const includedIds = new Set(rows.map((r) => r.officerId));
  const refs = (ids: Set<string>): OfficerRef[] => [...ids].map((id) => ({ id, name: officerName.get(id) ?? id })).sort((a, b) => a.name.localeCompare(b.name));
  const officerBreakdown: GroupOfficerBreakdown = {
    total: officers.length,
    includedCount: includedIds.size,
    byBucket: { approved: refs(byBucketSets.approved), submitted: refs(byBucketSets.submitted), draft: refs(byBucketSets.draft) },
    ...(includeUnplanned ? { withUnplannedRecovery: refs(unplannedOfficers) } : {}),
    excluded: officers.filter((o) => !includedIds.has(o.id)).map((o) => ({ name: o.name, reason: "No recovery plan in the selected states" })),
  };

  return { ...base, officers: officerBreakdown, rows };
}
