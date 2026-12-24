import { inOpenPlanningPeriod, OPEN_PLANNING_PERIOD } from "@/lib/open-planning-period";
import { actorDisplayName } from "@/features/accounts/identity";
import { assertAdminPermission, hasAdminPermission } from "@/features/accounts/permissions";
import "server-only";
import { isAdministrativeRole } from "@/features/accounts/permissions";

import { SEASON_MONTH_ORDER, calendarRows } from "@/lib/season-calendar";
import { Prisma, PlanStatus, ApprovalActionType, Role, SeasonStatus } from "@prisma/client";
import { randomUUID } from "node:crypto";
import { lockSeasonPlan, isForeignKeyViolation, type LockedSeasonPlan } from "@/lib/plan-row-lock.server";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import {
  assertOfficerInScope,
  getCurrentDealerIds,
  getCurrentManagerId,
  getOfficerScope,
  isPlanOwner,
} from "@/lib/scope";
import { planningProductsForOfficer, clearanceMapForGroup } from "@/features/users/catalogue.server";
import { loadEffectiveProduct } from "@/features/products/merge.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { loadDealerMarkerMap } from "@/lib/dealer-tags.server";
import { saveLinesSchema, remarksSchema, revisionRequestSchema } from "@/lib/validations/planning";
import { NotificationType } from "@prisma/client";
import { findOrCreateSeason, listSeasons } from "@/features/seasons/service.server";
import { writeAudit } from "@/lib/audit";
import {
  createNotification,
  notifyMany,
  getSuperAdminIds,
} from "@/features/notifications/service.server";
import { assembleWorkbookLine, type PlanningMode, type WorkbookLine } from "@/lib/calc";
import { labeledError } from "@/features/labels/labeled-error";
import { ADDITIONAL_TYPE, additionalRequestView, applyAdditionalApproval, assertAdditionalApprovable, carryAdditionalTargets, lockAdditionalScope, pendingCarriedAdditions, prepareAdditionalSubmission } from "./additional-plan.server";
import { assertLifecycleEditable, officerVisibilityWhere, isHiddenFromOfficer } from "./lifecycle.server";

const EDITABLE: PlanStatus[] = [PlanStatus.DRAFT, PlanStatus.RETURNED, PlanStatus.REJECTED];
const PENDING: PlanStatus[] = [PlanStatus.PENDING_RM, PlanStatus.PENDING_ADMIN];
/** Bounded limits for the short officer write transactions (a constant number of statements; nothing waits on the browser inside them). */
const PLAN_WRITE_TRANSACTION = { maxWait: 10_000, timeout: 15_000 };

/** A short human label for a plan, used in notification messages. */
async function planLabel(plan: { officerId: string; seasonId: string }): Promise<string> {
  const [officer, season] = await Promise.all([
    prisma.user.findUnique({ where: { id: plan.officerId }, select: { name: true } }),
    prisma.season.findUnique({ where: inOpenPlanningPeriod("season", { id: plan.seasonId }), select: { name: true, year: true } }),
  ]);
  return `${officer?.name ?? "Officer"} — ${season?.name ?? ""} ${season?.year ?? ""}`.trim();
}

function num(d: unknown): number {
  return typeof d === "object" && d !== null ? Number(d.toString()) : Number(d);
}

async function loadPlanOr404(planId: string) {
  const plan = await prisma.seasonPlan.findUnique({ where: inOpenPlanningPeriod("seasonPlan", { id: planId }) });
  if (!plan) throw new ApiError(404, "Plan not found");
  return plan;
}

/** Reading one plan: open seasons only, except that an Additional Plan request keeps its history readable after its season closes. */
const readablePlan = (id: string) => ({ id, OR: [OPEN_PLANNING_PERIOD.seasonPlan, { planningType: ADDITIONAL_TYPE }] });

async function assertSeasonOpen(seasonId: string) {
  const season = await prisma.season.findUnique({ where: inOpenPlanningPeriod("season", { id: seasonId }) });
  if (!season) throw new ApiError(404, "Season not found");
  if (season.status !== SeasonStatus.OPEN) {
    throw new ApiError(422, "The season is closed; plans cannot be created or edited"); // V5
  }
}

/**
 * The Dealer Planning columns = the canonical PLANNING pack sizes only (isPlanning), in
 * displayOrder (the workbook order — never sorted alphabetically). Non-planning pack sizes
 * that exist in the master (e.g. price-import sizes like "1 KG") are intentionally excluded
 * so the grid is an exact digital copy of the Excel workbook.
 */
function getPlanningPackSizes() {
  return prisma.packSize.findMany({
    where: { isActive: true, isPlanning: true },
    orderBy: { displayOrder: "asc" },
  });
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Tx = any;

/**
 * The ONE approval finalisation used everywhere a plan becomes APPROVED/active: supersede the
 * prior active version of the SAME planning type and activate this one. Planning figures always
 * read the current Product Master rate/NBV%, so stored line snapshots are not refreshed or read.
 */
async function finalizeApproval(
  tx: Tx,
  plan: { id: string; seasonId: string; officerId: string; planningType: string },
) {
  if (plan.planningType === "SEASONAL") {
    await lockAdditionalScope(tx, plan.seasonId, plan.officerId);
    // Read after the lock: a second approval of the same version must not add the carried targets again.
    const current = await tx.seasonPlan.findUnique({ where: { id: plan.id }, select: { status: true } });
    if (current?.status !== PlanStatus.APPROVED) await carryAdditionalTargets(tx, plan);
  }
  await tx.seasonPlan.updateMany({
    where: {
      seasonId: plan.seasonId,
      officerId: plan.officerId,
      planningType: plan.planningType,
      isActiveVersion: true,
      id: { not: plan.id },
    },
    data: { isActiveVersion: false },
  });
  await tx.seasonPlan.update({
    where: { id: plan.id },
    data: {
      status: PlanStatus.APPROVED,
      isActiveVersion: true,
      approvedAt: new Date(),
      revisionRequested: false,
      revisionReason: null,
    },
  });
}

/** Exported for reuse by the import service (Import as Approved). */
export async function finalizeApprovalTx(
  tx: Tx,
  plan: { id: string; seasonId: string; officerId: string; planningType: string },
) {
  return finalizeApproval(tx, plan);
}

async function recordAction(
  seasonPlanId: string,
  ctx: AuthContext,
  action: ApprovalActionType,
  fromStatus: PlanStatus | null,
  toStatus: PlanStatus | null,
  remarks?: string,
) {
  await prisma.approvalAction.create({
    data: { seasonPlanId, actorId: ctx.userId, ...(ctx.designation ? { actorDesignation: ctx.designation } : {}), action, fromStatus, toStatus, remarks },
  });
}

/* -------------------------- Create / resume draft ------------------------- */

export interface CreateSalesPlanInput {
  seasonId: string;
  planningType?: string; // SEASONAL | MONTHLY | YEARLY (default SEASONAL)
  officerId?: string; // Super Admin only; officers plan for themselves
  versionName?: string;
  description?: string;
}

/**
 * Create (or resume) a Sales Plan for a season, planning type and officer. A Sales
 * Officer always plans for themselves; a Super Admin may create on behalf of an
 * officer. All planning types share the same structure and calculation engine — the
 * type only categorises the plan (Section 39). Yearly = a single total target, no
 * month breakdown.
 */
export async function createSalesPlan(ctx: AuthContext, input: CreateSalesPlanInput): Promise<string> {
  const planningType = input.planningType ?? "SEASONAL";

  let officerId: string;
  if (ctx.role === Role.SALES_OFFICER) {
    officerId = ctx.userId;
  } else if (ctx.role === Role.REGIONAL_MANAGER) {
    // An RM creates plans only for THEMSELVES (My Plans) — same self-owned flow as a Sales Officer.
    officerId = ctx.userId;
  } else if (isAdministrativeRole(ctx.role)) {
    if (!input.officerId) throw new ApiError(422, "Select a Sales Officer for this plan");
    officerId = input.officerId;
  } else {
    throw new ApiError(403, "You are not allowed to create a plan");
  }

  // A Sales Officer / Regional Manager can neither create nor reopen a plan in a season that is not OPEN.
  if (ctx.role === Role.SALES_OFFICER || ctx.role === Role.REGIONAL_MANAGER) await assertSeasonOpen(input.seasonId);

  const officer = await prisma.user.findUnique({ where: { id: officerId } });
  // The owner must be an active Sales Officer, OR the Regional Manager creating their own plan.
  const ownerOk = officer && officer.isActive &&
    (officer.role === Role.SALES_OFFICER || (officer.role === Role.REGIONAL_MANAGER && officer.id === ctx.userId));
  if (!ownerOk) {
    throw new ApiError(422, "The selected plan owner is missing or inactive");
  }

  const existing = await prisma.seasonPlan.findMany({
    where: inOpenPlanningPeriod("seasonPlan", { seasonId: input.seasonId, officerId, planningType }),
    orderBy: { version: "desc" },
  });
  // Only ACTIVE plans block creation / are reopened. Archived (deactivated) or frozen (closed)
  // versions are ignored here, so after a Replace/Deactivate the admin can create a fresh plan.
  const isActiveLifecycle = (p: { lifecycleState?: string | null }) => (p.lifecycleState ?? "ACTIVE") === "ACTIVE";
  const editable = existing.find((p) => EDITABLE.includes(p.status) && isActiveLifecycle(p));
  if (editable) return editable.id;
  const pending = existing.find((p) => PENDING.includes(p.status) && isActiveLifecycle(p));
  if (pending) return pending.id;
  const approved = existing.find((p) => p.status === PlanStatus.APPROVED && p.isActiveVersion && isActiveLifecycle(p));
  if (approved) return approved.id; // read-only; revision required to change
  // A fresh plan takes the next version number so it never collides with an archived version.
  const nextVersion = (existing[0]?.version ?? 0) + 1;

  await assertSeasonOpen(input.seasonId);
  const dealerIds = await getCurrentDealerIds(officerId); // V4 — assigned dealers
  const [activeDealers, products, packSizes] = await Promise.all([
    // Defaulters are blocked from planning — never seed them into a new seasonal plan.
    prisma.dealer.findMany({ where: { id: { in: dealerIds }, isActive: true, status: { not: "DEFAULTER" } }, orderBy: { name: "asc" } }),
    // Products come from the officer's GROUP catalogue (active, at the group price); Master fallback when
    // the group has no catalogue. The group price is SNAPSHOTTED onto each line so the plan is price-stable.
    planningProductsForOfficer(officerId),
    getPlanningPackSizes(),
  ]);

  const plan = await prisma.seasonPlan.create({
    data: {
      seasonId: input.seasonId,
      officerId,
      planningType,
      version: nextVersion,
      versionName: input.versionName?.trim() || null,
      description: input.description?.trim() || null,
      status: PlanStatus.DRAFT,
      dealers: {
        create: activeDealers.map((d) => ({
          dealerId: d.id,
          lines: {
            create: products.map((p) => ({
              productId: p.productId,
              rateSnapshot: p.rate,
              nbvPercentSnapshot: p.nbvPercent,
              packs: { create: packSizes.map((ps) => ({ packSizeId: ps.id })) },
            })),
          },
        })),
      },
    },
  });
  return plan.id;
}

/** Backward-compatible helper: an officer opens/resumes their seasonal plan. */
export async function getOrCreateOfficerPlan(ctx: AuthContext, seasonId: string): Promise<string> {
  return createSalesPlan(ctx, { seasonId, planningType: "SEASONAL" });
}

/**
 * Dealer completion — mark a dealer intentionally skipped ("No Plan") with an optional
 * reason, or clear it. Owner officer (editable plan) or Super Admin only. No new calculation:
 * "Completed"/"Remaining" stay derived from the stored quantities.
 */
export async function setDealerNoPlan(
  ctx: AuthContext,
  planId: string,
  dealerId: string,
  noPlan: boolean,
  reason?: string,
): Promise<{ noPlan: boolean; noPlanReason: string | null }> {
  const noPlanReason = noPlan ? reason?.trim() || null : null;
  // No Plan changes completion, so it follows the same locked-row rule as saves and Submit.
  return prisma.$transaction(async (tx) => {
    const plan = await lockSeasonPlan(tx, planId);
    if (!plan) throw new ApiError(404, "Plan not found");
    const isOwner = isPlanOwner(ctx, plan.officerId);
    if (!(isOwner || isAdministrativeRole(ctx.role))) throw new ApiError(403, "You cannot change this plan");
    if (!EDITABLE.includes(plan.status)) throw new ApiError(409, "This plan is not editable");
    if (plan.planningType === ADDITIONAL_TYPE) throw labeledError(422, "sales_planning.additional.error.no_plan");
    assertLifecycleEditable(plan.lifecycleState);
    const updated = await tx.planDealer.updateMany({ where: { seasonPlanId: planId, dealerId }, data: { noPlan, noPlanReason } });
    if (updated.count === 0) throw new ApiError(404, "Dealer is not part of this plan");
    return { noPlan, noPlanReason };
  }, PLAN_WRITE_TRANSACTION);
}

export interface CreateSeasonalPlansInput {
  /** Stable id of an existing season (the Seasons master). Required for Sales Officers / Regional Managers. */
  seasonId?: string;
  /** Legacy descriptor — honoured for administrators only; never for SO/RM. */
  season?: { name: string; year: number; startMonth: number; endMonth: number };
  officerScope?: "single" | "multiple" | "all";
  officerIds?: string[];
}

/** OPEN seasons from the Seasons master, with the exact configured period and ordered months — what a planner may pick. */
export async function listOpenSeasonOptions() {
  const seasons = await listSeasons("", true);
  return seasons.map((s) => {
    const stored = s.startMonth && s.startYear && s.endMonth && s.endYear
      ? { startMonth: s.startMonth, startYear: s.startYear, endMonth: s.endMonth, endYear: s.endYear } : null;
    return { id: s.id, name: s.name, year: s.year, period: s.effectivePeriod ?? stored, months: s.months };
  });
}

/**
 * Seasonal create / reopen. The season comes from the Seasons master by id and MUST be OPEN (checked before an
 * existing draft is reopened too). A Sales Officer / Regional Manager can never create or modify a Season: their
 * only input is the id, and a descriptor from them is refused. Administrators keep the legacy descriptor path.
 */
export async function createSeasonalPlans(
  ctx: AuthContext,
  input: CreateSeasonalPlansInput,
): Promise<{ ids: string[] }> {
  let officerIds: string[];
  if (ctx.role === Role.SALES_OFFICER || ctx.role === Role.REGIONAL_MANAGER) {
    // Sales Officer and Regional Manager both create only their OWN plan (My Plans).
    officerIds = [ctx.userId];
  } else if (isAdministrativeRole(ctx.role)) {
    if (input.officerScope === "all") {
      const officers = await prisma.user.findMany({
        where: { role: Role.SALES_OFFICER, isActive: true },
        select: { id: true },
      });
      officerIds = officers.map((o) => o.id);
    } else {
      officerIds = input.officerIds ?? [];
    }
    if (officerIds.length === 0) throw new ApiError(422, "Select at least one Sales Officer");
  } else {
    throw new ApiError(403, "Only a Sales Officer or Super Admin can create a plan");
  }

  let seasonId: string;
  if (input.seasonId) {
    await assertSeasonOpen(input.seasonId); // existing + OPEN, whether a new draft is created or an existing one reopened
    seasonId = input.seasonId;
  } else if (!isAdministrativeRole(ctx.role)) {
    throw new ApiError(403, "Select an open season. Seasons are created only by an administrator.");
  } else if (input.season) {
    ({ id: seasonId } = await findOrCreateSeason({
      name: input.season.name,
      startMonth: input.season.startMonth,
      startYear: input.season.year,
      endMonth: input.season.endMonth,
      endYear: input.season.year,
    }));
  } else {
    throw new ApiError(422, "Select a season");
  }

  const ids: string[] = [];
  for (const officerId of officerIds) {
    // Admin creates on behalf of the officer; an officer's own id is taken from ctx.
    ids.push(
      await createSalesPlan(ctx, {
        seasonId,
        planningType: "SEASONAL",
        officerId: isAdministrativeRole(ctx.role) ? officerId : undefined,
      }),
    );
  }
  return { ids };
}

/* -------------------------------- Detail ---------------------------------- */

export async function getPlanDetail(ctx: AuthContext, planId: string) {
  const [plan, planningPacks] = await Promise.all([
    prisma.seasonPlan.findUnique({
      where: readablePlan(planId),
      include: {
        season: { select: { name: true, year: true, status: true, seasonalMode: true } },
        officer: { select: { name: true, groupId: true } },
        // Exclude monthly-only additions (fromMonthlyPlan), deactivated/deleted dealers
        // (isActive=false) and Defaulters (blocked from planning) so the seasonal view shows
        // only plan-eligible seasonal dealers. Existing PlanDealer rows are preserved on disk.
        dealers: {
          where: { OR: [
            { seasonPlan: { planningType: ADDITIONAL_TYPE } },
            { fromMonthlyPlan: false, dealer: { isActive: true, status: { not: "DEFAULTER" } } },
          ] },
          include: {
            dealer: { select: { name: true, isActive: true } },
            lines: {
              where: { isAdditional: false },
              include: {
                product: {
                  select: {
                    name: true,
                    technicalName: true,
                    rate: true,
                    nbvPercent: true,
                    isActive: true,
                  },
                },
                packs: true,
                monthlyEntries: { select: { planQty: true, saleQty: true, saleValue: true } },
              },
            },
          },
        },
      },
    }),
    getPlanningPackSizes(),
  ]);
  if (!plan) throw new ApiError(404, "Plan not found");
  // A deactivated plan is invisible to the Sales Officer (Admin/RM can still open it).
  if (isHiddenFromOfficer(ctx, (plan as { lifecycleState?: string }).lifecycleState)) throw new ApiError(404, "Plan not found");
  await assertOfficerInScope(ctx, plan.officerId);
  // Clearance flags (group-specific, by the plan officer's group + productId) — display-only tag.
  const clearance = await clearanceMapForGroup((plan.officer as { groupId: string | null }).groupId);

  // Grid columns = canonical PLANNING packs UNION every pack that already holds a stored
  // quantity in THIS plan. `isPlanning` governs which columns NEW plans get, but it must
  // never hide (or, on save, erase) historical data — so any pack with qty > 0 here is
  // shown even if it is no longer a planning pack. Empty non-planning packs stay hidden.
  const usedPackIds = new Set<string>();
  for (const pd of plan.dealers)
    for (const l of pd.lines)
      for (const pk of l.packs) if (pk.quantity > 0) usedPackIds.add(pk.packSizeId);
  const planningIds = new Set(planningPacks.map((p) => p.id));
  const extraIds = [...usedPackIds].filter((id) => !planningIds.has(id));
  const extraPacks = extraIds.length
    ? ((await prisma.packSize.findMany({
        where: { id: { in: extraIds } },
        select: { id: true, name: true, displayOrder: true },
      })) as { id: string; name: string; displayOrder: number }[])
    : [];
  const columnPacks = [...planningPacks, ...extraPacks].sort((a, b) => a.displayOrder - b.displayOrder);

  // Product Merge (Phase 12): resolve each line's OPERATIONAL identity (survivor) once. Raw productId /
  // planLineId are kept untouched (editing + cell keys), but read/aggregation views group by the effective
  // identity so a merged source (e.g. TAANDAB) rolls up under the survivor (TANDAB) with no double counting.
  const eff = await loadEffectiveProduct();
  // DISPLAY-only: alias-preferred dealer names for the Seasonal plan grid (identity stays the dealer id).
  const dealerIds = plan.dealers.map((pd) => pd.dealerId);
  const [seasonalAliasNames, dealerTags] = await Promise.all([
    loadDealerAliasNameMap(dealerIds),
    loadDealerMarkerMap(dealerIds),
  ]);

  // An Additional Plan request holds only the requested additions; the figures it adds to come from the official plan.
  const additional = plan.planningType === ADDITIONAL_TYPE ? await additionalRequestView(plan) : null;
  const missingPacks = (additional?.extraPackIds ?? []).filter((id) => !columnPacks.some((pack) => pack.id === id));
  if (missingPacks.length) {
    columnPacks.push(...await prisma.packSize.findMany({ where: { id: { in: missingPacks } }, select: { id: true, name: true, displayOrder: true } }));
    columnPacks.sort((a, b) => a.displayOrder - b.displayOrder);
  }

  // Additions approved after this version was opened are added when it is approved; say so while it is still being edited or reviewed.
  const carriedAdditions = plan.planningType === "SEASONAL" && plan.status !== PlanStatus.APPROVED ? await pendingCarriedAdditions(plan) : [];

  const isOwner = isPlanOwner(ctx, plan.officerId);
  const canEdit = isOwner && EDITABLE.includes(plan.status) && plan.season.status === SeasonStatus.OPEN && (plan.lifecycleState ?? "ACTIVE") === "ACTIVE";
  // Admin Override: a Super Admin may correct the APPROVED, active version (read-only flag only).
  const canAdminEdit =
    isAdministrativeRole(ctx.role) &&
    plan.status === PlanStatus.APPROVED &&
    plan.isActiveVersion &&
    ((plan as { lifecycleState?: string }).lifecycleState ?? "ACTIVE") === "ACTIVE";

  return {
    id: plan.id,
    seasonId: plan.seasonId,
    seasonName: `${plan.season.name} ${plan.season.year}`,
    seasonOpen: plan.season.status === SeasonStatus.OPEN,
    officerId: plan.officerId,
    officerName: plan.officer.name,
    planningType: plan.planningType,
    versionName: plan.versionName,
    description: plan.description,
    source: plan.source,
    version: plan.version,
    status: plan.status,
    isActiveVersion: plan.isActiveVersion,
    revisionRequested: plan.revisionRequested,
    revisionReason: plan.revisionReason,
    lastSavedAt: plan.lastSavedAt,
    canEdit,
    canAdminEdit,
    // Planning mode saved on THIS season (never the current global default) — Section 38.
    seasonalMode: additional?.mode ?? plan.season.seasonalMode as PlanningMode,
    additional: additional?.request,
    carriedAdditions,
    // Columns: canonical planning packs + any pack with stored data in this plan (workbook order).
    packSizes: columnPacks.map((ps) => ({ id: ps.id, name: ps.name })),
    // Approved markers travel with the authorized plan, not a separate client metadata request.
    dealerTags,
    dealers: plan.dealers
      .sort((a, b) => a.dealer.name.localeCompare(b.dealer.name))
      .map((pd) => ({
        planDealerId: pd.id,
        dealerId: pd.dealerId,
        dealerName: seasonalAliasNames.get(pd.dealerId) ?? pd.dealer.name,
        dealerActive: pd.dealer.isActive,
        noPlan: pd.noPlan,
        noPlanReason: pd.noPlanReason,
        lines: pd.lines
          .sort((a, b) => a.product.name.localeCompare(b.product.name))
          .map((l) => {
            const { monthlyEntries } = l;
            const official = additional?.lineOf(pd.dealerId, l.productId);
            return {
              planLineId: l.id,
              productId: l.productId,
              productName: l.product.name,
              // Operational identity for read/aggregation grouping (survivor after a Product Merge; itself otherwise).
              effectiveProductId: eff.effId(l.productId),
              effectiveProductName: eff.meta(eff.effId(l.productId))?.name ?? l.product.name,
              technicalName: l.product.technicalName,
              productActive: l.product.isActive,
              isClearance: clearance.has(l.productId),
              clearanceQty: clearance.get(l.productId)?.clearanceQty ?? null,
              // Auto-added by Sales Upload (unplanned sold product) — drives the "Auto Added" badge.
              isAutoAdded: (l as { isAutoAdded?: boolean }).isAutoAdded ?? false,
              // Planning pricing is the price FROZEN on the line (rateSnapshot), set from the Group
              // Catalogue at creation; falls back to the live Master price for legacy/unset lines.
              // An addition to an approved line is valued at that line's own price.
              rate: official?.rate ?? num((l as { rateSnapshot?: unknown }).rateSnapshot ?? l.product.rate),
              nbvPercent: official?.nbvPercent ?? num((l as { nbvPercentSnapshot?: unknown }).nbvPercentSnapshot ?? l.product.nbvPercent),
              approved: additional ? { current: official ? official.current : 0, packs: official?.packs ?? {}, month: official?.month, pending: official?.pending } : undefined,
              // Planning Configuration: how this line was stored (null => PACK_SIZE).
              inputMode: (l.inputMode as PlanningMode | null) ?? null,
              inputValue: l.inputValue !== null ? num(l.inputValue) : null,
              // All stored pack quantities (totals sum every row, incl. deactivated packs).
              packs: Object.fromEntries(l.packs.map((pk) => [pk.packSizeId, pk.quantity])),
              // Read-only roll-ups for the workbook columns (Actual / Live Monthly).
              liveMonthlyQty: monthlyEntries.reduce(
                (s: number, e: { planQty: number }) => s + e.planQty,
                0,
              ),
              actualQty: monthlyEntries.reduce(
                (s: number, e: { saleQty: number }) => s + e.saleQty,
                0,
              ),
              // Actual SALES VALUE is only the uploaded Sales-file value. Never price actuals
              // from the Master Price List.
              actualAmount: monthlyEntries.reduce((s: number, e: { saleQty: number; saleValue: unknown }) => {
                void e.saleQty;
                return s + num(e.saleValue ?? 0);
              }, 0),
            };
          }),
      })),
  };
}

/* ------------------------------ Workbook View ----------------------------- */

/**
 * Read-only "digital Excel workbook" for one plan, one dealer at a time. Pure
 * presentation: it only assembles Seasonal + Monthly + Actuals through the shared
 * calc engine (assembleWorkbookLine) — no business logic of its own.
 */
export async function getWorkbook(ctx: AuthContext, planId: string, dealerId?: string) {
  const plan = await prisma.seasonPlan.findUnique({
    where: inOpenPlanningPeriod("seasonPlan", { id: planId }),
    include: {
      season: { select: { name: true, year: true, seasonalMode: true } },
      officer: { select: { name: true } },
      dealers: {
        include: {
          dealer: { select: { name: true } },
          lines: {
            include: {
              product: { select: { name: true, rate: true, nbvPercent: true } },
              packs: { select: { quantity: true } },
              monthlyEntries: { select: { seasonMonthId: true, planQty: true, saleQty: true, saleValue: true } },
            },
          },
        },
      },
    },
  });
  if (!plan) throw new ApiError(404, "Plan not found");
  await assertOfficerInScope(ctx, plan.officerId);

  const months = await prisma.seasonMonth.findMany({
    where: inOpenPlanningPeriod("seasonMonth", { seasonId: plan.seasonId }),
    orderBy: SEASON_MONTH_ORDER,
    select: { id: true, name: true, order: true, calendarMonth: true, calendarYear: true },
  });

  // DISPLAY-only: alias-preferred dealer names in the Seasonal dealer selector (identity stays the dealer id).
  const dealerListAliasNames = await loadDealerAliasNameMap(plan.dealers.map((pd) => pd.dealerId));
  const dealerList = plan.dealers
    .map((pd) => ({ dealerId: pd.dealerId, dealerName: dealerListAliasNames.get(pd.dealerId) ?? pd.dealer.name }))
    .sort((a, b) => a.dealerName.localeCompare(b.dealerName));
  const selectedDealerId = dealerId && dealerList.some((d) => d.dealerId === dealerId)
    ? dealerId
    : dealerList[0]?.dealerId ?? "";

  const pd = plan.dealers.find((d) => d.dealerId === selectedDealerId);
  const rows = (pd?.lines ?? [])
    .map((l) => {
      // Snapshot-first (frozen at creation) with live-Master fallback.
      const rate = num((l as { rateSnapshot?: unknown }).rateSnapshot ?? l.product.rate);
      const nbvPct = num((l as { nbvPercentSnapshot?: unknown }).nbvPercentSnapshot ?? l.product.nbvPercent);
      const lineMode = (l.inputMode as PlanningMode | null) ?? "PACK_SIZE";
      const seasonalInput =
        lineMode === "PACK_SIZE"
          ? l.packs.reduce((s, pk) => s + pk.quantity, 0)
          : l.inputValue !== null
            ? num(l.inputValue)
            : 0;
      const byMonth = new Map<string, { planQty: number; saleQty: number; saleValue: unknown }>(
        l.monthlyEntries.map((e: { seasonMonthId: string; planQty: number; saleQty: number; saleValue: unknown }) => [
          e.seasonMonthId,
          e,
        ]),
      );
      const planQ = months.map((m: { id: string }) => byMonth.get(m.id)?.planQty ?? 0);
      const saleQ = months.map((m: { id: string }) => byMonth.get(m.id)?.saleQty ?? 0);
      const saleAmounts = months.map((m: { id: string }) => num(byMonth.get(m.id)?.saleValue ?? 0));
      const line: WorkbookLine = assembleWorkbookLine(lineMode, seasonalInput, planQ, saleQ, saleAmounts, rate, nbvPct);
      return { productId: l.productId, productName: l.product.name, line };
    })
    .filter((r) => (r.line.targetQty ?? 0) > 0 || r.line.actualQty > 0 || r.line.liveMonthlyQty > 0)
    .sort((a, b) => a.productName.localeCompare(b.productName));

  // Progress summary = simple sums of the per-line workbook figures (no new math).
  const progress = rows.reduce(
    (acc, r) => {
      acc.targetQty += r.line.targetQty ?? 0;
      acc.monthlyPlannedQty += r.line.liveMonthlyQty;
      acc.actualQty += r.line.actualQty;
      acc.planAmount += r.line.planAmount ?? 0;
      acc.actualAmount += r.line.actualAmount;
      return acc;
    },
    { targetQty: 0, monthlyPlannedQty: 0, actualQty: 0, planAmount: 0, actualAmount: 0 },
  );

  return {
    planId: plan.id,
    seasonName: `${plan.season.name} ${plan.season.year}`,
    officerName: plan.officer.name,
    planningType: plan.planningType,
    seasonalMode: plan.season.seasonalMode as PlanningMode,
    months: calendarRows(months),
    dealers: dealerList,
    selectedDealerId,
    rows,
    progress: {
      ...progress,
      pendingQty: progress.targetQty - progress.actualQty,
      remainingAllocation: progress.targetQty - progress.monthlyPlannedQty,
      achievement: progress.targetQty > 0 ? progress.actualQty / progress.targetQty : 0,
    },
  };
}

/* ----------------------------- Save (autosave) ---------------------------- */

/** The editability rule every officer write of a seasonal plan shares, checked on the LOCKED row inside the write's own transaction. */
function assertSeasonPlanWritable(plan: LockedSeasonPlan | null, ctx: AuthContext, refused: string): asserts plan is LockedSeasonPlan {
  if (!plan) throw new ApiError(404, "Plan not found");
  if (!(isPlanOwner(ctx, plan.officerId))) throw new ApiError(403, "Only the owning Sales Officer can edit this plan"); // V11
  if (!EDITABLE.includes(plan.status)) throw new ApiError(409, refused); // V12/V13
  assertLifecycleEditable(plan.lifecycleState);
  if (plan.seasonStatus !== SeasonStatus.OPEN) throw new ApiError(422, "The season is closed; plans cannot be created or edited"); // V5
}

export async function saveLines(ctx: AuthContext, planId: string, raw: unknown) {
  const { lines: sent } = saveLinesSchema.parse(raw);
  // The same line sent twice in one request: the later entry wins (as the former one-by-one writes did).
  const lines = [...new Map(sent.map((l) => [`${l.dealerId}|${l.productId}`, l])).values()];

  // What was stored, exactly as written below — returned so the editor can update its cached plan (completion / submit gate) without re-reading the whole plan.
  const acknowledged: { dealerId: string; productId: string; inputMode: "TOTAL_QUANTITY" | "AMOUNT" | "NBV" | null; inputValue: number | null; packs: Record<string, number> }[] = [];
  let lastSavedAt: Date;
  try {
    lastSavedAt = await prisma.$transaction(async (tx) => {
      // Editability is checked on the LOCKED plan row: a Submit (or approval / lifecycle change) of this plan waits for this save, and a save that
      // arrives after a Submit is refused here — it can never write into a submitted plan.
      assertSeasonPlanWritable(await lockSeasonPlan(tx, planId), ctx, "This plan is submitted or approved and cannot be edited");

      // (dealerId, productId) → planLineId, for the sent lines only (lines that are not part of this plan are ignored, as before).
      const found = lines.length === 0 ? [] : await tx.$queryRaw<{ id: string; dealerId: string; productId: string }[]>(Prisma.sql`
        SELECT l."id", d."dealerId", l."productId"
        FROM "PlanLine" l
        JOIN "PlanDealer" d ON d."id" = l."planDealerId"
        JOIN unnest(${lines.map((l) => l.dealerId)}::text[], ${lines.map((l) => l.productId)}::text[]) AS v("dealerId", "productId")
          ON v."dealerId" = d."dealerId" AND v."productId" = l."productId"
        WHERE d."seasonPlanId" = ${planId}`);
      const lineMap = new Map(found.map((l) => [`${l.dealerId}|${l.productId}`, l.id]));

      const packRows: { planLineId: string; packSizeId: string; quantity: number }[] = [];
      const packLineIds: string[] = [];
      const valueRows: { planLineId: string; mode: "TOTAL_QUANTITY" | "AMOUNT" | "NBV"; value: number }[] = [];
      for (const line of lines) {
        const planLineId = lineMap.get(`${line.dealerId}|${line.productId}`);
        if (!planLineId) continue; // not part of this plan — ignore
        const mode = line.mode ?? "PACK_SIZE";
        if (mode === "PACK_SIZE") {
          // Legacy/default: per-pack quantities are the source of truth for this line (a pack sent twice: the later one wins).
          const packs = [...new Map(line.packs.map((p) => [p.packSizeId, p.quantity])).entries()];
          for (const [packSizeId, quantity] of packs) packRows.push({ planLineId, packSizeId, quantity });
          packLineIds.push(planLineId);
          acknowledged.push({ dealerId: line.dealerId, productId: line.productId, inputMode: null, inputValue: null, packs: Object.fromEntries(packs) });
        } else {
          // Non-pack mode: store the single entered value; quantities in TOTAL_QUANTITY are whole numbers, amount/NBV keep decimals. Packs are left
          // untouched but ignored while inputMode is set.
          const rawValue = line.value ?? 0;
          valueRows.push({ planLineId, mode, value: mode === "TOTAL_QUANTITY" ? Math.max(0, Math.floor(rawValue)) : rawValue });
          acknowledged.push({ dealerId: line.dealerId, productId: line.productId, inputMode: mode, inputValue: null, packs: {} });
        }
      }

      // A bounded number of statements whatever the number of lines / pack sizes (the former writes were one statement per pack per line).
      if (packRows.length > 0) {
        await tx.$executeRaw(Prisma.sql`
          INSERT INTO "PlanLinePack" ("id", "planLineId", "packSizeId", "quantity")
          SELECT v."id", v."planLineId", v."packSizeId", v."quantity"
          FROM unnest(${packRows.map(() => randomUUID())}::text[], ${packRows.map((r) => r.planLineId)}::text[], ${packRows.map((r) => r.packSizeId)}::text[], ${packRows.map((r) => r.quantity)}::int[])
            AS v("id", "planLineId", "packSizeId", "quantity")
          ON CONFLICT ("planLineId", "packSizeId") DO UPDATE SET "quantity" = EXCLUDED."quantity"`);
      }
      if (packLineIds.length > 0) {
        await tx.$executeRaw(Prisma.sql`UPDATE "PlanLine" SET "inputMode" = NULL, "inputValue" = NULL WHERE "id" = ANY(${packLineIds}::text[])`);
      }
      if (valueRows.length > 0) {
        // Decimal values travel as text, so the database rounds them exactly as it did for the former per-line update (Decimal 14,4).
        const stored = await tx.$queryRaw<{ id: string; inputValue: string | null }[]>(Prisma.sql`
          UPDATE "PlanLine" l SET "inputMode" = v."mode", "inputValue" = v."value"
          FROM unnest(${valueRows.map((r) => r.planLineId)}::text[], ${valueRows.map((r) => r.mode)}::text[], ${valueRows.map((r) => String(r.value))}::numeric[]) AS v("id", "mode", "value")
          WHERE l."id" = v."id"
          RETURNING l."id", l."inputValue"::text AS "inputValue"`);
        const storedById = new Map(stored.map((r) => [r.id, r.inputValue == null ? null : Number(r.inputValue)]));
        // The value AS STORED (not the raw input), matched to its acknowledgement.
        const ackByLine = new Map(acknowledged.map((a) => [lineMap.get(`${a.dealerId}|${a.productId}`), a]));
        for (const r of valueRows) { const a = ackByLine.get(r.planLineId); if (a) a.inputValue = storedById.get(r.planLineId) ?? null; }
      }
      return (await tx.seasonPlan.update({ where: { id: planId }, data: { lastSavedAt: new Date() }, select: { lastSavedAt: true } })).lastSavedAt;
    }, PLAN_WRITE_TRANSACTION);
  } catch (error) {
    if (isForeignKeyViolation(error)) throw new ApiError(409, "A referenced record no longer exists. Please refresh and sign in again.");
    throw error;
  }
  // `lines`: the acknowledged values (pack quantities are merged into the line's stored packs; a non-pack line keeps its packs). Existing callers only read lastSavedAt.
  return { lastSavedAt, lines: acknowledged };
}

/* --------------------------- Products of a draft --------------------------- */

/** Catalogue products one dealer does not have in this seasonal plan: they joined the catalogue after the draft (or the version it was copied from) was made. */
export async function seasonalProductCandidates(ctx: AuthContext, planId: string, dealerId: string) {
  const plan = await loadPlanOr404(planId);
  await assertOfficerInScope(ctx, plan.officerId);
  if (plan.planningType === ADDITIONAL_TYPE) throw new ApiError(404, "Plan not found");
  const [catalogue, present] = await Promise.all([
    planningProductsForOfficer(plan.officerId),
    prisma.planLine.findMany({ where: { isAdditional: false, planDealer: { seasonPlanId: planId, dealerId } }, select: { productId: true } }),
  ]);
  const listed = new Set(present.map((line) => line.productId));
  const missing = catalogue.filter((product) => !listed.has(product.productId)).map((product) => product.productId);
  const names = await prisma.product.findMany({ where: { id: { in: missing } }, orderBy: { name: "asc" }, select: { id: true, name: true } });
  return names.map((product) => ({ productId: product.id, productName: product.name }));
}

/** Put a catalogue product into the plan at zero, for every dealer without it — the same rows, and the same price, a new plan would have started with. */
export async function addSeasonalProduct(ctx: AuthContext, planId: string, productId: string) {
  return prisma.$transaction(async (tx) => {
    const plan = await lockSeasonPlan(tx, planId);
    assertSeasonPlanWritable(plan, ctx, "This plan is submitted or approved and cannot be edited");
    if (plan.planningType === ADDITIONAL_TYPE) throw new ApiError(404, "Plan not found");
    const product = (await planningProductsForOfficer(plan.officerId, tx)).find((entry) => entry.productId === productId);
    if (!product) throw labeledError(422, "sales_planning.seasonal.add_product.unavailable");
    // A row that only a month used so far becomes a seasonal one; its figures stay.
    await tx.planLine.updateMany({ where: { productId, isAdditional: true, planDealer: { seasonPlanId: planId } }, data: { isAdditional: false } });
    const dealers = await tx.planDealer.findMany({ where: { seasonPlanId: planId, lines: { none: { productId } } }, select: { id: true } });
    await tx.planLine.createMany({ skipDuplicates: true, data: dealers.map((dealer) => ({ planDealerId: dealer.id, productId, rateSnapshot: product.rate, nbvPercentSnapshot: product.nbvPercent })) });
    await tx.seasonPlan.update({ where: { id: planId }, data: { lastSavedAt: new Date() } });
    return { added: dealers.length };
  }, PLAN_WRITE_TRANSACTION);
}

/* ------------------------------ Submit / recall --------------------------- */

export async function submitPlan(ctx: AuthContext, planId: string) {
  // V31 — every dealer in the plan must currently be assigned to the officer. Assignment is not plan state, so it is read before the transaction.
  const preview = await loadPlanOr404(planId);
  if (!(isPlanOwner(ctx, preview.officerId))) throw new ApiError(403, "Only the owning Sales Officer can submit this plan");
  const currentDealers = new Set(await getCurrentDealerIds(preview.officerId));

  // Status, completion and the status change are decided on the LOCKED plan row: a save still running finishes first (its values count), a later
  // save is refused, and a second Submit (double click, another tab) waits and then gets the already-submitted answer — exactly one submission.
  const { plan, nextStatus, managerId } = await prisma.$transaction(async (tx) => {
    const plan = await lockSeasonPlan(tx, planId);
    if (!plan) throw new ApiError(404, "Plan not found");
    if (!EDITABLE.includes(plan.status)) throw new ApiError(409, "This plan cannot be submitted in its current state");
    assertLifecycleEditable(plan.lifecycleState);
    if (plan.seasonStatus !== SeasonStatus.OPEN) throw new ApiError(422, "The season is closed; plans cannot be created or edited"); // V5
    if (plan.planningType === ADDITIONAL_TYPE) await prepareAdditionalSubmission(tx, plan);

    // Use the SAME eligibility rule as the seasonal view/draft (loadPlan): only currently plannable dealers (Active, non-Defaulter) must be accounted
    // for. An Inactive/Defaulter dealer is hidden from the planning UI, so it must not count as "required" here — otherwise a deactivated dealer that
    // still has a historical PlanDealer row would block submission with no way to plan it. Historical rows are preserved; they are only excluded from
    // the gate (and from the stray/ownership check below, which must not trip on them).
    // Dealer completion: every dealer must be Completed (≥1 stored quantity) or explicitly marked "No Plan" — one aggregate over the stored lines.
    const planDealers = await tx.$queryRaw<{ dealerId: string; dealerName: string; noPlan: boolean; hasQty: boolean }[]>(Prisma.sql`
      SELECT pd."dealerId", dl."name" AS "dealerName", pd."noPlan",
             COALESCE(BOOL_OR((l."inputValue" IS NOT NULL AND l."inputValue" > 0)
               OR EXISTS (SELECT 1 FROM "PlanLinePack" pk WHERE pk."planLineId" = l."id" AND pk."quantity" > 0)), false) AS "hasQty"
      FROM "PlanDealer" pd
      JOIN "Dealer" dl ON dl."id" = pd."dealerId"
      LEFT JOIN "PlanLine" l ON l."planDealerId" = pd."id"
      WHERE pd."seasonPlanId" = ${planId} AND dl."isActive" = true AND dl."status" <> 'DEFAULTER'
      GROUP BY pd."id", pd."dealerId", dl."name", pd."noPlan"
      ORDER BY dl."name"`);
    const stray = planDealers.filter((pd) => !currentDealers.has(pd.dealerId));
    if (stray.length > 0) {
      throw new ApiError(
        422,
        `These dealers are no longer assigned to you: ${stray.map((s) => s.dealerName).join(", ")}`,
      );
    }
    const remaining = planDealers.filter((pd) => !pd.noPlan && !pd.hasQty);
    if (remaining.length > 0) {
      throw new ApiError(
        422,
        `Every dealer must be planned or marked "No Plan". Not yet accounted for: ${remaining.map((r) => r.dealerName).join(", ")}`,
      );
    }

    const managerId = await getCurrentManagerId(plan.officerId, tx);
    const nextStatus = managerId ? PlanStatus.PENDING_RM : PlanStatus.PENDING_ADMIN;
    await tx.seasonPlan.update({ where: { id: planId }, data: { status: nextStatus, submittedAt: new Date() } });
    // The approval history entry commits together with the status change (never one without the other).
    await tx.approvalAction.create({ data: { seasonPlanId: planId, actorId: ctx.userId, ...(ctx.designation ? { actorDesignation: ctx.designation } : {}), action: ApprovalActionType.SUBMIT, fromStatus: plan.status, toStatus: nextStatus } });
    return { plan, nextStatus, managerId };
  }, PLAN_WRITE_TRANSACTION);

  // Notifications are sent after the commit (a notification failure must not undo a recorded submission — as before).
  const label = await planLabel(plan);
  if (nextStatus === PlanStatus.PENDING_RM && managerId) {
    await createNotification({
      userId: managerId,
      type: NotificationType.PLAN_SUBMITTED,
      title: "Plan submitted for approval",
      message: `${label} is awaiting your approval.`,
      relatedEntityType: "SeasonPlan",
      relatedEntityId: planId,
    });
  } else {
    await notifyMany(await getSuperAdminIds(), {
      type: NotificationType.PLAN_SUBMITTED,
      title: "Plan submitted for approval",
      message: `${label} is awaiting Super Admin approval.`,
      relatedEntityType: "SeasonPlan",
      relatedEntityId: planId,
    });
  }
  return { status: nextStatus };
}

export async function recallPlan(ctx: AuthContext, planId: string) {
  const plan = await loadPlanOr404(planId);
  if (!(isPlanOwner(ctx, plan.officerId))) {
    throw new ApiError(403, "Only the owning Sales Officer can recall this plan");
  }
  if (!PENDING.includes(plan.status)) {
    throw new ApiError(409, "Only a submitted plan can be recalled");
  }
  assertLifecycleEditable(plan.lifecycleState);
  if (plan.planningType === ADDITIONAL_TYPE) {
    await prisma.$transaction(async tx => {
      const changed = await tx.seasonPlan.updateMany({ where: { id: planId, status: plan.status, lifecycleState: "ACTIVE", season: { status: "OPEN" } }, data: { status: PlanStatus.DRAFT } });
      if (!changed.count) throw labeledError(409, "sales_planning.additional.error.changed");
      await tx.approvalAction.create({ data: { seasonPlanId: planId, actorId: ctx.userId, action: ApprovalActionType.RECALL, fromStatus: plan.status, toStatus: PlanStatus.DRAFT } });
    });
  } else {
    await prisma.seasonPlan.update({ where: { id: planId }, data: { status: PlanStatus.DRAFT } });
    await recordAction(planId, ctx, ApprovalActionType.RECALL, plan.status, PlanStatus.DRAFT);
  }
  return { status: PlanStatus.DRAFT };
}

/* ------------------------------- Approvals -------------------------------- */

async function assertCurrentApprover(ctx: AuthContext, plan: { officerId: string; status: PlanStatus }) {
  if (plan.status === PlanStatus.PENDING_RM) {
    // Super Admin has FINAL authority and may act on a submitted plan directly — RM approval is never a
    // prerequisite for the admin (a plan sitting at Pending RM stays admin-actionable). RM flow unchanged.
    if (isAdministrativeRole(ctx.role)) return;
    const managerId = await getCurrentManagerId(plan.officerId);
    if (ctx.userId !== managerId) {
      throw new ApiError(403, "Only the assigned Regional Manager can act on this plan"); // V15
    }
  } else if (plan.status === PlanStatus.PENDING_ADMIN) {
    if (!isAdministrativeRole(ctx.role)) {
      throw new ApiError(403, "Only the Super Admin can act on this plan"); // V15
    }
  } else {
    throw new ApiError(409, "This plan is not awaiting approval");
  }
}

export async function approvePlan(ctx: AuthContext, planId: string) {
  assertAdminPermission(ctx, "salesPlanning", "approve");
  assertAdminPermission(ctx, "approvals", "approve");
  const plan = await loadPlanOr404(planId);
  await assertCurrentApprover(ctx, plan);
  assertLifecycleEditable(plan.lifecycleState);

  if (plan.planningType === ADDITIONAL_TYPE) {
    const status = await prisma.$transaction(async tx => {
      await lockAdditionalScope(tx, plan.seasonId, plan.officerId);
      const locked = await lockSeasonPlan(tx, plan.id);
      if (!locked || locked.status !== plan.status || locked.lifecycleState !== "ACTIVE") {
        throw labeledError(409, "sales_planning.additional.error.changed");
      }
      const next = locked.status === "PENDING_RM" && !isAdministrativeRole(ctx.role) ? PlanStatus.PENDING_ADMIN : PlanStatus.APPROVED;
      if (next === PlanStatus.APPROVED) await applyAdditionalApproval(tx, plan, ctx);
      else await assertAdditionalApprovable(tx, plan);
      await tx.seasonPlan.update({ where: { id: plan.id }, data: {
        status: next, isActiveVersion: false, ...(next === PlanStatus.APPROVED ? { approvedAt: new Date() } : {}),
      } });
      await tx.approvalAction.create({ data: {
        seasonPlanId: plan.id, actorId: ctx.userId, actorDesignation: ctx.designation,
        action: "APPROVE", fromStatus: locked.status, toStatus: next,
      } });
      return next;
    }, { timeout: 60_000, maxWait: 10_000 });
    const message = `${await planLabel(plan)} · Additional Plan ${status === PlanStatus.APPROVED ? "approved and added to the plan." : "awaits final approval."}`;
    if (status === PlanStatus.APPROVED) await createNotification({
      userId: plan.officerId, type: NotificationType.PLAN_APPROVED, title: "Additional Plan approved",
      message, relatedEntityType: "SeasonPlan", relatedEntityId: planId,
    });
    else await notifyMany(await getSuperAdminIds(), {
      type: NotificationType.PLAN_SUBMITTED, title: "Additional Plan awaiting approval",
      message, relatedEntityType: "SeasonPlan", relatedEntityId: planId,
    });
    return { status };
  }

  // RM approving a Pending-RM plan advances it to Pending Super Admin (RM workflow UNCHANGED).
  if (plan.status === PlanStatus.PENDING_RM && !isAdministrativeRole(ctx.role)) {
    await prisma.seasonPlan.update({
      where: { id: planId },
      data: { status: PlanStatus.PENDING_ADMIN },
    });
    await recordAction(
      planId,
      ctx,
      ApprovalActionType.APPROVE,
      PlanStatus.PENDING_RM,
      PlanStatus.PENDING_ADMIN,
    );
    await notifyMany(await getSuperAdminIds(), {
      type: NotificationType.PLAN_SUBMITTED,
      title: "Plan awaiting Super Admin approval",
      message: `${await planLabel(plan)} was approved by the Regional Manager and awaits final approval.`,
      relatedEntityType: "SeasonPlan",
      relatedEntityId: planId,
    });
    return { status: PlanStatus.PENDING_ADMIN };
  }

  // Super Admin FINAL approval → snapshot prices, activate version, supersede prior. Reachable from
  // Pending Super Admin (normal) OR directly from Pending RM (Super Admin override — RM step skipped).
  const overrodeRm = plan.status === PlanStatus.PENDING_RM; // admin approving before the RM
  const fromStatus = plan.status;
  await prisma.$transaction(async (tx) => {
    await finalizeApproval(tx, plan);
  }, { timeout: 60_000, maxWait: 10_000 }); // may also carry approved Additional Plan targets into this version
  await recordAction(
    planId,
    ctx,
    ApprovalActionType.APPROVE,
    fromStatus,
    PlanStatus.APPROVED,
    overrodeRm ? "Super Admin override approval (approved directly from Pending RM; RM approval skipped)" : undefined,
  );
  await createNotification({
    userId: plan.officerId,
    type: NotificationType.PLAN_APPROVED,
    title: "Plan approved",
    message: `${await planLabel(plan)} has been approved. Monthly planning is now available.`,
    relatedEntityType: "SeasonPlan",
    relatedEntityId: planId,
  });
  return { status: PlanStatus.APPROVED };
}

export async function returnPlan(ctx: AuthContext, planId: string, raw: unknown) {
  assertAdminPermission(ctx, "salesPlanning", "return");
  assertAdminPermission(ctx, "approvals", "return");
  const { remarks } = remarksSchema.parse(raw); // V14
  const plan = await loadPlanOr404(planId);
  await assertCurrentApprover(ctx, plan);
  assertLifecycleEditable(plan.lifecycleState);
  if (plan.planningType === ADDITIONAL_TYPE) {
    await prisma.$transaction(async tx => {
      const changed = await tx.seasonPlan.updateMany({ where: { id: planId, status: plan.status, lifecycleState: "ACTIVE", season: { status: "OPEN" } }, data: { status: PlanStatus.RETURNED } });
      if (!changed.count) throw labeledError(409, "sales_planning.additional.error.changed");
      await tx.approvalAction.create({ data: { seasonPlanId: planId, actorId: ctx.userId, action: ApprovalActionType.RETURN, fromStatus: plan.status, toStatus: PlanStatus.RETURNED, remarks } });
    });
  } else {
    await prisma.seasonPlan.update({ where: { id: planId }, data: { status: PlanStatus.RETURNED } });
    await recordAction(planId, ctx, ApprovalActionType.RETURN, plan.status, PlanStatus.RETURNED, remarks);
  }
  await createNotification({
    userId: plan.officerId,
    type: NotificationType.PLAN_RETURNED,
    title: "Plan returned",
    message: `${await planLabel(plan)} was returned: "${remarks}"`,
    relatedEntityType: "SeasonPlan",
    relatedEntityId: planId,
  });
  return { status: PlanStatus.RETURNED };
}

export async function rejectPlan(ctx: AuthContext, planId: string, raw: unknown) {
  assertAdminPermission(ctx, "salesPlanning", "reject");
  assertAdminPermission(ctx, "approvals", "reject");
  const { remarks } = remarksSchema.parse(raw); // V14
  const plan = await loadPlanOr404(planId);
  await assertCurrentApprover(ctx, plan);
  assertLifecycleEditable(plan.lifecycleState);
  if (plan.planningType === ADDITIONAL_TYPE) {
    await prisma.$transaction(async tx => {
      const changed = await tx.seasonPlan.updateMany({ where: { id: planId, status: plan.status, lifecycleState: "ACTIVE", season: { status: "OPEN" } }, data: { status: PlanStatus.REJECTED } });
      if (!changed.count) throw labeledError(409, "sales_planning.additional.error.changed");
      await tx.approvalAction.create({ data: { seasonPlanId: planId, actorId: ctx.userId, action: ApprovalActionType.REJECT, fromStatus: plan.status, toStatus: PlanStatus.REJECTED, remarks } });
    });
  } else {
    await prisma.seasonPlan.update({ where: { id: planId }, data: { status: PlanStatus.REJECTED } });
    await recordAction(planId, ctx, ApprovalActionType.REJECT, plan.status, PlanStatus.REJECTED, remarks);
  }
  await createNotification({
    userId: plan.officerId,
    type: NotificationType.PLAN_RETURNED,
    title: "Plan rejected",
    message: `${await planLabel(plan)} was rejected: "${remarks}"`,
    relatedEntityType: "SeasonPlan",
    relatedEntityId: planId,
  });
  return { status: PlanStatus.REJECTED };
}

/* ------------------------------- Revisions -------------------------------- */

export async function requestRevision(ctx: AuthContext, planId: string, raw: unknown) {
  const { reason } = revisionRequestSchema.parse(raw);
  const plan = await loadPlanOr404(planId);
  if (!(isPlanOwner(ctx, plan.officerId))) {
    throw new ApiError(403, "Only the owning Sales Officer can request a revision");
  }
  if (!(plan.status === PlanStatus.APPROVED && plan.isActiveVersion)) {
    throw new ApiError(409, "Only the active approved plan can be revised");
  }
  assertLifecycleEditable(plan.lifecycleState);
  await prisma.seasonPlan.update({
    where: { id: planId },
    data: { revisionRequested: true, revisionReason: reason },
  });
  await recordAction(planId, ctx, ApprovalActionType.REQUEST_REVISION, plan.status, plan.status, reason);
  await notifyMany(await getSuperAdminIds(), {
    type: NotificationType.SYSTEM,
    title: "Revision requested",
    message: `${await planLabel(plan)}: revision requested — "${reason}"`,
    relatedEntityType: "SeasonPlan",
    relatedEntityId: planId,
  });
  return { revisionRequested: true };
}

/** Super Admin authorizes: copy the approved version into a new DRAFT version. */
export async function authorizeRevision(ctx: AuthContext, planId: string): Promise<string> {
  if (!isAdministrativeRole(ctx.role)) {
    throw new ApiError(403, "Only the Super Admin can authorize a revision");
  }
  const scope = await loadPlanOr404(planId);
  const { plan, newPlan, nextVersion } = await prisma.$transaction(async (tx) => {
    // An Additional Plan approval is either in this copy or approved after it, never lost between reading the plan and creating the version.
    await lockAdditionalScope(tx, scope.seasonId, scope.officerId);
    const plan = await tx.seasonPlan.findUnique({
      where: inOpenPlanningPeriod("seasonPlan", { id: planId }),
      include: { dealers: { include: { lines: { include: { packs: true } } } } },
    });
    if (!plan) throw new ApiError(404, "Plan not found");
    if (!(plan.status === PlanStatus.APPROVED && plan.isActiveVersion)) {
      throw new ApiError(409, "Only the active approved plan can be revised");
    }
    assertLifecycleEditable(plan.lifecycleState);

    const maxVersion = await tx.seasonPlan.aggregate({
      where: { seasonId: plan.seasonId, officerId: plan.officerId, planningType: { not: ADDITIONAL_TYPE } },
      _max: { version: true },
    });
    const nextVersion = (maxVersion._max.version ?? plan.version) + 1;

    const newPlan = await tx.seasonPlan.create({
      data: {
        seasonId: plan.seasonId,
        officerId: plan.officerId,
        version: nextVersion,
        status: PlanStatus.DRAFT,
        supersedesId: plan.id,
        dealers: {
          create: plan.dealers.map((pd) => ({
            dealerId: pd.dealerId,
            lines: {
              create: pd.lines.map((l) => ({
                productId: l.productId,
                // Snapshots are NOT copied — a new version uses live prices until its own approval.
                // Planning-mode inputs ARE copied so the revision starts from the same figures.
                inputMode: l.inputMode,
                inputValue: l.inputValue,
                packs: {
                  create: l.packs.map((pk) => ({ packSizeId: pk.packSizeId, quantity: pk.quantity })),
                },
              })),
            },
          })),
        },
      },
    });
    return { plan, newPlan, nextVersion };
  }, { timeout: 60_000, maxWait: 10_000 });

  await prisma.seasonPlan.update({ where: { id: plan.id }, data: { revisionRequested: false } });
  await recordAction(
    plan.id,
    ctx,
    ApprovalActionType.AUTHORIZE_REVISION,
    plan.status,
    plan.status,
    `Revision authorized → version ${nextVersion}`,
  );
  await createNotification({
    userId: plan.officerId,
    type: NotificationType.REVISION_AUTHORIZED,
    title: "Revision authorized",
    message: `${await planLabel(plan)}: version ${nextVersion} is open for editing.`,
    relatedEntityType: "SeasonPlan",
    relatedEntityId: newPlan.id,
  });
  return newPlan.id;
}

/* ------------------------------- History / lists -------------------------- */

export async function getPlanHistory(ctx: AuthContext, planId: string) {
  const plan = await prisma.seasonPlan.findUnique({ where: readablePlan(planId) });
  if (!plan) throw new ApiError(404, "Plan not found");
  await assertOfficerInScope(ctx, plan.officerId);

  const [actions, versions] = await Promise.all([
    prisma.approvalAction.findMany({
      where: { seasonPlanId: planId },
      include: { actor: { select: { name: true } } },
      orderBy: { createdAt: "asc" },
    }),
    prisma.seasonPlan.findMany({
      where: inOpenPlanningPeriod("seasonPlan", { seasonId: plan.seasonId, officerId: plan.officerId, planningType: plan.planningType }),
      orderBy: { version: "asc" },
      select: { id: true, version: true, status: true, isActiveVersion: true, approvedAt: true },
    }),
  ]);

  return {
    versions,
    timeline: actions.map((a) => ({
      id: a.id,
      actorName: actorDisplayName(a.actor.name, a.actorDesignation),
      action: a.action,
      fromStatus: a.fromStatus,
      toStatus: a.toStatus,
      remarks: a.remarks,
      createdAt: a.createdAt,
    })),
  };
}

export async function listPlans(ctx: AuthContext, seasonId?: string, mine = false) {
  const scope = await getOfficerScope(ctx);
  // "My Plans" narrows to the caller's own plans (used by RMs, who otherwise see the whole group).
  const officerWhere = mine ? ctx.userId : scope.all ? undefined : { in: scope.ids };
  const plans = await prisma.seasonPlan.findMany({
    where: inOpenPlanningPeriod("seasonPlan", {
      seasonId: seasonId || undefined,
      officerId: officerWhere,
      // Deactivated plans are hidden from the Sales Officer; Admin/RM still see them.
      ...officerVisibilityWhere(ctx),
    }),
    include: {
      season: { select: { name: true, year: true, seasonalMode: true } },
      officer: { select: { name: true, territory: true, group: { select: { name: true } } } },
    },
    orderBy: [{ updatedAt: "desc" }],
  });
  // TEMP DIAGNOSTIC (approval visibility, prod-only empty). Remove after diagnosis.
  if (ctx.role === Role.SALES_OFFICER && mine) {
    console.log(`[approvals-debug:seasonal] sessionUserId=${ctx.userId} username=${ctx.username} resultCount=${plans.length}`);
  }
  return plans.map((p) => ({
    id: p.id,
    seasonId: p.seasonId,
    seasonName: `${p.season.name} ${p.season.year}`,
    officerId: p.officerId,
    officerName: p.officer.name,
    territory: (p.officer as { territory?: string | null }).territory ?? null,
    groupName: (p.officer as { group?: { name: string } | null }).group?.name ?? null,
    planningType: p.planningType,
    planningMode: p.season.seasonalMode,
    versionName: p.versionName,
    source: p.source,
    version: p.version,
    status: p.status,
    lifecycleState: (p as { lifecycleState?: string }).lifecycleState ?? "ACTIVE",
    isActiveVersion: p.isActiveVersion,
    lastSavedAt: p.lastSavedAt,
    submittedAt: p.submittedAt,
    createdAt: p.createdAt,
    updatedAt: p.updatedAt,
  }));
}

/* --------------------------- Duplicate / delete --------------------------- */

function canManagePlan(ctx: AuthContext, plan: { officerId: string }): boolean {
  return (
    isAdministrativeRole(ctx.role) ||
    (isPlanOwner(ctx, plan.officerId))
  );
}

/** Delete a DRAFT plan (cascades dealers/lines/packs/monthly/actions). Draft-only, by owner or admin. */
export async function deleteSalesPlan(ctx: AuthContext, planId: string) {
  const plan = await loadPlanOr404(planId);
  if (!canManagePlan(ctx, plan)) {
    throw new ApiError(403, "You cannot delete this plan");
  }
  if (plan.status !== PlanStatus.DRAFT) {
    throw new ApiError(409, "Only draft plans can be deleted");
  }
  await prisma.seasonPlan.delete({ where: { id: planId } });
  await writeAudit({
    userId: ctx.userId, actorDesignation: ctx.designation,
    action: "DEACTIVATE",
    entity: "seasonPlan",
    entityId: planId,
    summary: `Deleted draft plan (${plan.planningType})`,
  });
  return { deleted: true };
}

/** Duplicate a plan's structure into a new DRAFT version (no snapshots, no monthly entries). */
export async function duplicateSalesPlan(ctx: AuthContext, planId: string): Promise<string> {
  const plan = await prisma.seasonPlan.findUnique({
    where: inOpenPlanningPeriod("seasonPlan", { id: planId }),
    include: { dealers: { include: { lines: { include: { packs: true } } } } },
  });
  if (!plan) throw new ApiError(404, "Plan not found");
  if (!canManagePlan(ctx, plan)) throw new ApiError(403, "You cannot duplicate this plan");
  if (plan.planningType === ADDITIONAL_TYPE) throw labeledError(422, "sales_planning.additional.error.no_duplicate");

  const maxVersion = await prisma.seasonPlan.aggregate({
    where: { seasonId: plan.seasonId, officerId: plan.officerId, planningType: plan.planningType },
    _max: { version: true },
  });
  const nextVersion = (maxVersion._max.version ?? plan.version) + 1;

  const copy = await prisma.seasonPlan.create({
    data: {
      seasonId: plan.seasonId,
      officerId: plan.officerId,
      planningType: plan.planningType,
      version: nextVersion,
      versionName: plan.versionName ? `Copy of ${plan.versionName}` : "Copy",
      description: plan.description,
      source: plan.source,
      status: PlanStatus.DRAFT,
      dealers: {
        create: plan.dealers.map((pd) => ({
          dealerId: pd.dealerId,
          lines: {
            create: pd.lines.map((l) => ({
              productId: l.productId,
              inputMode: l.inputMode,
              inputValue: l.inputValue,
              packs: { create: l.packs.map((pk) => ({ packSizeId: pk.packSizeId, quantity: pk.quantity })) },
            })),
          },
        })),
      },
    },
  });
  await writeAudit({
    userId: ctx.userId, actorDesignation: ctx.designation,
    action: "CREATE",
    entity: "seasonPlan",
    entityId: copy.id,
    summary: `Duplicated plan → v${nextVersion} (${plan.planningType})`,
  });
  return copy.id;
}

/** Plans awaiting the current user's action (approvals inbox). */
export async function getApprovalsInbox(ctx: AuthContext) {
  if (ctx.role === Role.CUSTOM_ADMIN && !hasAdminPermission(ctx, "salesPlanning")) return [];
  // TEMP DIAGNOSTIC (approval visibility, prod-only empty). This endpoint is the RM/Admin queue; a Sales
  // Officer legitimately gets []. Logged so the prod session id + role are visible in the request trace.
  // Remove after diagnosis.
  console.log(`[approvals-debug:inbox] role=${ctx.role} sessionUserId=${ctx.userId} username=${ctx.username}`);
  if (ctx.role === Role.SALES_OFFICER) return [];
  const scope = await getOfficerScope(ctx);

  const pending = await prisma.seasonPlan.findMany({
    where:
      inOpenPlanningPeriod("seasonPlan", isAdministrativeRole(ctx.role)
        ? {
            // Closed/deactivated plans are frozen and never appear in the approval queue.
            lifecycleState: "ACTIVE",
            OR: [
              // Super Admin override authority: RM-pending plans are also actionable by the admin
              // directly, so they surface in the admin queue too (RM still sees/approves them normally).
              { status: PlanStatus.PENDING_RM },
              { status: PlanStatus.PENDING_ADMIN },
              { status: PlanStatus.APPROVED, isActiveVersion: true, revisionRequested: true },
            ],
          }
        : { status: PlanStatus.PENDING_RM, officerId: { in: scope.ids }, lifecycleState: "ACTIVE" }),
    include: {
      season: { select: { name: true, year: true } },
      officer: { select: { name: true } },
      additionalRequest: { select: { dealerType: true, planType: true, monthName: true } },
    },
    orderBy: { submittedAt: "asc" },
  });

  // TEMP DIAGNOSTIC: scope + result count for the RM/Admin queue. Remove after diagnosis.
  console.log(`[approvals-debug:inbox] role=${ctx.role} scopeIds=${JSON.stringify(scope.ids)} pendingCount=${pending.length}`);

  return pending.map((p) => ({
    id: p.id,
    seasonName: `${p.season.name} ${p.season.year}`,
    officerName: p.officer.name,
    planningType: p.planningType,
    additional: p.planningType === ADDITIONAL_TYPE ? p.additionalRequest ?? { dealerType: "NEW", planType: "SEASONAL", monthName: null } : undefined,
    version: p.version,
    status: p.status,
    revisionRequested: p.revisionRequested,
    revisionReason: p.revisionReason,
    submittedAt: p.submittedAt,
  }));
}
