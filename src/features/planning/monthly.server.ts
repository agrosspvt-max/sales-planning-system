import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import "server-only";
import { isAdministrativeRole } from "@/features/accounts/permissions";

import { SEASON_MONTH_ORDER, calendarRows } from "@/lib/season-calendar";
import { PlanStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { assertOfficerInScope, isPlanOwner } from "@/lib/scope";
import { clearanceMapForGroup } from "@/features/users/catalogue.server";
import { loadEffectiveProduct, type EffectiveProductResolver } from "@/features/products/merge.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { saveMonthlySchema } from "@/lib/validations/planning";
import { figuresForMode, isQuantityMode, type PlanningMode } from "@/lib/calc";
import { getEditableMonthMap, assertMonthOpen } from "./planning-state.server";
import { configuredSeasonMonths } from "./group-report-period";
import { isMonthEditable, type MonthStatus } from "./planning-state";

function num(d: unknown): number {
  return typeof d === "object" && d !== null ? Number(d.toString()) : Number(d);
}

/** The season target for a line expressed in the active monthly unit. */
function targetForMonthlyMode(
  seasonalFig: { totalQty: number | null; amount: number | null; nbv: number | null },
  monthlyMode: PlanningMode,
): number {
  if (isQuantityMode(monthlyMode)) return seasonalFig.totalQty ?? 0;
  if (monthlyMode === "AMOUNT") return seasonalFig.amount ?? 0;
  return seasonalFig.nbv ?? 0; // NBV
}

async function loadActiveApprovedPlan(planId: string) {
  const plan = await prisma.seasonPlan.findUnique({ where: inOpenPlanningPeriod("seasonPlan", { id: planId }) });
  if (!plan) throw new ApiError(404, "Plan not found");
  if (!(plan.status === PlanStatus.APPROVED && plan.isActiveVersion)) {
    // V8 — monthly planning is blocked until the seasonal plan is approved.
    throw new ApiError(409, "Monthly planning is available only for the active approved plan");
  }
  return plan;
}

export async function getMonthly(ctx: AuthContext, planId: string) {
  const plan = await loadActiveApprovedPlan(planId);
  await assertOfficerInScope(ctx, plan.officerId);

  const [season, planDealers, months] = await Promise.all([
    prisma.season.findUnique({
      where: inOpenPlanningPeriod("season", { id: plan.seasonId }),
      select: { name: true, year: true, monthlyMode: true, startMonth:true,startYear:true,endMonth:true,endYear:true },
    }),
    prisma.planDealer.findMany({
      where: { seasonPlanId: planId },
      include: {
        dealer: { select: { name: true } },
        lines: {
          include: {
            product: { select: { name: true, rate: true, nbvPercent: true } },
            packs: { select: { quantity: true } },
            monthlyEntries: true,
          },
        },
      },
    }),
    prisma.seasonMonth.findMany({ where: inOpenPlanningPeriod("seasonMonth", { seasonId: plan.seasonId }), orderBy: SEASON_MONTH_ORDER }),
  ]);

  const isOwner = isPlanOwner(ctx, plan.officerId);
  // Mode saved on THIS season, never the current global default.
  const monthlyMode = (season?.monthlyMode ?? "PACK_SIZE") as PlanningMode;
  // Clearance flags (group-specific, by the plan officer's group + productId) — display-only.
  const officer = (await prisma.user.findUnique({ where: { id: plan.officerId }, select: { groupId: true } })) as { groupId: string | null } | null;
  const clearance = await clearanceMapForGroup(officer?.groupId ?? null);
  // Product Merge (Phase 12): operational identity per line (survivor after a merge) for read/aggregation grouping.
  const eff = await loadEffectiveProduct();
  // DISPLAY-only: alias-preferred dealer names (identity stays the dealer id on every row/line).
  const aliasNames = await loadDealerAliasNameMap(planDealers.map((pd) => pd.dealerId));

  return {
    planId: plan.id,
    seasonName: season ? `${season.name} ${season.year}` : "",
    canEdit: isOwner || isAdministrativeRole(ctx.role), // manual actuals: owner SO or admin
    monthlyMode,
    months: calendarRows(months).map((m) => {
      const status = ((m as { status?: string }).status as MonthStatus) ?? "OPEN";
      return { id: m.id, name: m.name, calendarMonth: m.calendarMonth, calendarYear: m.calendarYear, order: m.order, status, editable: isMonthEditable(status) };
    }),
    summaryMonths: calendarRows(configuredSeasonMonths({...season,months})).map(m=>({...m,status:m.status as MonthStatus,editable:false})),
    dealers: buildMonthlyDealers(planDealers, months, monthlyMode, eff, clearance, aliasNames),
  };
}

/**
 * Shared monthly dealer/product transform — reused by both the (legacy) all-months
 * `getMonthly` view and the first-class single-month `getMonthlyPlan` view. It re-expresses
 * each line's seasonal target in the active monthly unit and projects stored MonthlyEntry
 * values per month. NO calculation is duplicated — figures come from `lib/calc`.
 */
export function buildMonthlyDealers(
  planDealers: MonthlyPlanDealerRow[],
  months: { id: string }[],
  monthlyMode: PlanningMode,
  eff: EffectiveProductResolver, // Product Merge (Phase 12): operational identity per line, for read/aggregation grouping
  clearance?: Map<string, { clearanceQty: number | null }>, // group-specific clearance (by productId), display-only
  aliasNames?: Map<string, string>, // DISPLAY-only alias-preferred dealer names (by dealer id); identity unchanged
) {
  const valueMode = !isQuantityMode(monthlyMode);
  return planDealers
    .slice()
    .sort((a, b) => a.dealer.name.localeCompare(b.dealer.name))
    .map((pd) => ({
      dealerId: pd.dealerId,
      dealerName: aliasNames?.get(pd.dealerId) ?? pd.dealer.name,
      // A dealer added to this plan from Monthly Planning (new dealer).
      isNewDealer: pd.fromMonthlyPlan ?? false,
      products: pd.lines
        .map((line) => {
          // Snapshot-first pricing (frozen on the line at creation) with live-Master fallback.
          const rate = num(line.rateSnapshot ?? line.product.rate);
          const nbvPercent = num(line.nbvPercentSnapshot ?? line.product.nbvPercent);
          // The season target comes from the line's OWN stored seasonal mode,
          // re-expressed in the active monthly unit.
          const seasonalMode: PlanningMode = (line.inputMode as PlanningMode | null) ?? "PACK_SIZE";
          const seasonalInput =
            seasonalMode === "PACK_SIZE"
              ? line.packs.reduce((sum, pk) => sum + pk.quantity, 0)
              : line.inputValue !== null
                ? num(line.inputValue)
                : 0;
          const seasonalFig = figuresForMode(seasonalMode, seasonalInput, rate, nbvPercent);
          const target = targetForMonthlyMode(seasonalFig, monthlyMode);
          return { line, rate, nbvPercent, target, seasonalFig };
        })
        .filter(
          (x) =>
            // Existing additional products remain visible, preserving the established monthly
            // planning behaviour and all previously entered values. A zero-value MonthlyEntry
            // also makes a seasonal product explicitly added to this month visible before a
            // quantity is entered.
            (x.line.isAdditional ?? false) ||
            (x.line.isAutoAdded ?? false) ||
            x.target > 0 ||
            x.line.monthlyEntries.length > 0,
        )
        .sort((a, b) => a.line.product.name.localeCompare(b.line.product.name))
        .map(({ line, rate, nbvPercent, target, seasonalFig }) => {
          const entryByMonth = new Map(line.monthlyEntries.map((e) => [e.seasonMonthId, e]));
          return {
            planLineId: line.id,
            productId: line.productId,
            productName: line.product.name,
            effectiveProductId: eff.effId(line.productId),
            effectiveProductName: eff.meta(eff.effId(line.productId))?.name ?? line.product.name,
            isAdditional: line.isAdditional ?? false,
            isAutoAdded: line.isAutoAdded ?? false,
            isClearance: clearance?.has(line.productId) ?? false,
            clearanceQty: clearance?.get(line.productId)?.clearanceQty ?? null,
            rate,
            nbvPercent,
            // State Product Master NBV% (live master, ignores the plan snapshot) — used for Planned NBV.
            masterNbvPercent: num(line.product.nbvPercent),
            target,
            seasonPlanAmount: seasonalFig.amount ?? 0,
            seasonPlanNbv: seasonalFig.nbv ?? 0,
            monthly: Object.fromEntries(
              months.map((m) => {
                const e = entryByMonth.get(m.id);
                const plan = valueMode ? num(e?.planValue ?? 0) : e?.planQty ?? 0;
                const sale = valueMode ? num(e?.saleValue ?? 0) : num(e?.saleQty ?? 0);
                // Actual SALES VALUE comes only from the uploaded Sales file.
                const saleAmount = num(e?.saleValue ?? 0);
                return [m.id, { plan, sale, saleAmount }];
              }),
            ),
          };
        }),
    }));
}

interface MonthlyEntryRow {
  seasonMonthId: string;
  planQty: number;
  // Prisma returns Decimal(18,6). Keep it unknown like the other numeric DB fields and convert with num().
  saleQty: unknown;
  planValue: unknown;
  saleValue: unknown;
}
interface MonthlyLineRow {
  id: string;
  productId: string;
  product: { name: string; rate: unknown; nbvPercent: unknown };
  rateSnapshot?: unknown;
  nbvPercentSnapshot?: unknown;
  inputMode: string | null;
  inputValue: unknown;
  isAdditional?: boolean;
  isAutoAdded?: boolean;
  packs: { quantity: number }[];
  monthlyEntries: MonthlyEntryRow[];
}
interface MonthlyPlanDealerRow {
  dealerId: string;
  dealer: { name: string };
  fromMonthlyPlan?: boolean;
  lines: MonthlyLineRow[];
}

export async function saveMonthly(ctx: AuthContext, planId: string, raw: unknown) {
  const { entries } = saveMonthlySchema.parse(raw);
  const plan = await loadActiveApprovedPlan(planId);
  // The owning Sales Officer enters plan & actuals for their own plan; a Super Admin may
  // also enter actuals (manual Actual Sales entry) on any plan. Manual entry and the future
  // Tally Import write to the SAME MonthlyEntry records — one actual-sales store.
  const isOwner = isPlanOwner(ctx, plan.officerId);
  if (!(isOwner || isAdministrativeRole(ctx.role))) {
    throw new ApiError(403, "Only the owning Sales Officer or a Super Admin can enter monthly figures");
  }

  const validMonths = new Set(
    (
      await prisma.seasonMonth.findMany({ where: inOpenPlanningPeriod("seasonMonth", { seasonId: plan.seasonId }), select: { id: true } })
    ).map((m) => m.id),
  );
  const validLines = new Set(
    (
      await prisma.planLine.findMany({
        where: { planDealer: { seasonPlanId: planId } },
        select: { id: true },
      })
    ).map((l) => l.id),
  );
  // Open-Month gate (Section 42): entry is only allowed for months management has OPENed.
  // This is the single enforcement point — no month checks elsewhere.
  const editableByMonth = await getEditableMonthMap(plan.seasonId);

  await prisma.$transaction(async (tx) => {
    for (const e of entries) {
      if (!validLines.has(e.planLineId)) {
        throw new ApiError(422, "Plan line is not part of this plan");
      }
      if (!validMonths.has(e.seasonMonthId)) {
        throw new ApiError(422, "Month does not belong to this season"); // V28 (belongs-to-season)
      }
      assertMonthOpen(editableByMonth, e.seasonMonthId);
      const existing = (await tx.monthlyEntry.findUnique({
        where: {
          planLineId_seasonMonthId: { planLineId: e.planLineId, seasonMonthId: e.seasonMonthId },
        },
      })) as {
        planQty: number;
        planValue: unknown;
      } | null;

      const mode = (e.mode ?? "PACK_SIZE") as PlanningMode;
      const where = {
        planLineId_seasonMonthId: { planLineId: e.planLineId, seasonMonthId: e.seasonMonthId },
      };

      // Actual sales (saleQty / saleValue) are owned by the Sales Upload only; monthly saving
      // writes plan fields exclusively and preserves any imported actuals on the same entry.
      if (isQuantityMode(mode)) {
        const planQty = e.planQty ?? existing?.planQty ?? 0;
        await tx.monthlyEntry.upsert({
          where,
          create: { planLineId: e.planLineId, seasonMonthId: e.seasonMonthId, planQty },
          update: { planQty },
        });
      } else {
        const planValue = e.planValue ?? num(existing?.planValue ?? 0);
        await tx.monthlyEntry.upsert({
          where,
          create: { planLineId: e.planLineId, seasonMonthId: e.seasonMonthId, inputMode: mode, planValue },
          update: { inputMode: mode, planValue },
        });
      }
    }
  });

  return { saved: true };
}
