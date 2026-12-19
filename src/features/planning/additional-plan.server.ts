import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, PlanStatus } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { getOfficerScope, isPlanOwner, assertOfficerInScope, getCurrentOwnerByDealer } from "@/lib/scope";
import { planningProductsForOfficer } from "@/features/users/catalogue.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { isAdministrativeRole, hasAdminPermission } from "@/features/accounts/permissions";
import { salesSyncEnabled } from "@/features/tally/rollout";
import { configuredSeasonMonths, monthKey } from "./group-report-period";
import { lockSeasonPlan } from "@/lib/plan-row-lock.server";

export const ADDITIONAL_TYPE = "ADDITIONAL";
type Tx = Prisma.TransactionClient;
const editable: PlanStatus[] = ["DRAFT", "RETURNED", "REJECTED"];
const linesInclude = { lines: { include: { packs: true } } } as const;
type DealerPlan = Prisma.PlanDealerGetPayload<{ include: typeof linesInclude }>;
const hasTarget = (dealer: DealerPlan) => dealer.lines.some(line =>
  line.inputMode && line.inputMode !== "PACK_SIZE" ? Number(line.inputValue ?? 0) > 0 : line.packs.some(pack => pack.quantity > 0),
);

/** A verified appointment is recorded in the existing append-only Party Planning history. */
export const verifiedAppointment: Prisma.PartyMonthlyPlanWhereInput = {
  approvalStatus: "APPROVED",
  opStatus: "APPOINTED",
  appointedDealerId: { not: null },
  statusEvents: { some: {
    newStatus: "APPOINTED",
    receivedInfo: { path: ["additionalPlanVerified"], equals: true },
  } },
};
const baseScope = (seasonId: string, officerId: string) => ({ seasonId, officerId });
const activeSeasonal = (seasonId: string, officerId: string): Prisma.SeasonPlanWhereInput => ({
  ...baseScope(seasonId, officerId), planningType: "SEASONAL", status: "APPROVED",
  isActiveVersion: true, lifecycleState: "ACTIVE", season: { status: "OPEN" },
});

/** Serialize additions and approvals for the same officer and season, including seasonal revisions. */
export async function lockAdditionalScope(tx: Tx, seasonId: string, officerId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"additional-plan:" + seasonId}), hashtext(${officerId}))`;
}

/**
 * Appointments from ANY season qualify (e.g. a dealer appointed in Kharif Party Planning can join the
 * Rabi Additional Plan). The appointment is a one-time event; the season-specific guards are the
 * caller's: no target yet in this season's Seasonal Plan, and not already in this season's batches.
 */
async function eligibleAppointments(db: Tx, officerId: string, verified = true) {
  const rows = await db.partyMonthlyPlan.findMany({
    where: { ...verifiedAppointment, ...(verified ? {} : { statusEvents: { none: verifiedAppointment.statusEvents!.some } }), ownerId: officerId,
      appointedDealer: { status: "ACTIVE", isActive: true, deletedAt: null } },
    select: { id: true, appointedDealer: { select: { id: true, name: true } } },
  });
  const dealers = [...new Map(rows.flatMap(row => row.appointedDealer ? [[row.appointedDealer.id, { ...row.appointedDealer, appointmentId: row.id }] as const] : [])).values()];
  const owners = await getCurrentOwnerByDealer(dealers.map(dealer => dealer.id), db);
  return dealers.filter(dealer => owners.get(dealer.id) === officerId);
}

export async function listAdditionalFiles(ctx: AuthContext) {
  const scope = await getOfficerScope(ctx);
  const plans = await prisma.seasonPlan.findMany({
    where: { season: { status: "OPEN" }, officerId: scope.all ? undefined : { in: scope.ids },
      lifecycleState: "ACTIVE",
      OR: [{ planningType: "SEASONAL", status: "APPROVED", isActiveVersion: true }, { planningType: ADDITIONAL_TYPE }] },
    select: { id: true, seasonId: true, officerId: true, planningType: true,
      season: { select: { name: true, year: true } }, officer: { select: { name: true, group: { select: { name: true } } } } },
    orderBy: { updatedAt: "desc" },
  });
  const files = new Map<string, { seasonId: string; officerId: string; seasonName: string; officerName: string; state: string | null }>();
  for (const plan of plans) files.set(JSON.stringify([plan.seasonId, plan.officerId]), {
    seasonId: plan.seasonId, officerId: plan.officerId, seasonName: `${plan.season.name} ${plan.season.year}`,
    officerName: plan.officer.name, state: plan.officer.group?.name ?? null,
  });
  return [...files.values()];
}

/** One continuous file is assembled from the immutable approval batches of its officer and season. */
export async function getAdditionalFile(ctx: AuthContext, seasonId: string, officerId: string) {
  await assertOfficerInScope(ctx, officerId);
  const [base, batches, appointments, unverified] = await Promise.all([
    prisma.seasonPlan.findFirst({ where: activeSeasonal(seasonId, officerId), include: { dealers: { include: linesInclude } } }),
    prisma.seasonPlan.findMany({
      where: { ...baseScope(seasonId, officerId), planningType: ADDITIONAL_TYPE, lifecycleState: "ACTIVE", season: { status: "OPEN" } },
      select: { id: true, version: true, status: true, approvedAt: true, dealers: { select: { dealerId: true, dealer: { select: { name: true } } } } },
      orderBy: { version: "asc" },
    }),
    isPlanOwner(ctx, officerId) ? eligibleAppointments(prisma, officerId) : [],
    isAdministrativeRole(ctx.role) && hasAdminPermission(ctx, "partyPlanning", "approve") ? eligibleAppointments(prisma, officerId, false) : [],
  ]);
  const used = new Set(batches.flatMap(batch => batch.dealers.map(dealer => dealer.dealerId)));
  const alreadyPlanned = new Set(base?.dealers.filter(hasTarget).map(dealer => dealer.dealerId));
  const eligible = base ? appointments.filter(dealer => !used.has(dealer.id) && !alreadyPlanned.has(dealer.id)) : [];
  const aliases = await loadDealerAliasNameMap([...used, ...eligible.map(dealer => dealer.id)]);
  return {
    unverified,
    basePlanId: base?.id ?? null, canAdd: !!base && isPlanOwner(ctx, officerId),
    dealers: batches.flatMap(batch => batch.dealers.map(dealer => ({
      dealerId: dealer.dealerId, name: aliases.get(dealer.dealerId) ?? dealer.dealer.name,
      planId: batch.id, version: batch.version, status: batch.status, approvedAt: batch.approvedAt?.toISOString() ?? null,
    }))),
    eligible: eligible.map(dealer => ({ id: dealer.id, name: aliases.get(dealer.id) ?? dealer.name })).sort((a,b) => a.name.localeCompare(b.name)),
  };
}

export async function addAdditionalDealer(ctx: AuthContext, seasonId: string, officerId: string, dealerId: string) {
  if (!isPlanOwner(ctx, officerId)) throw new ApiError(403, "Only the owning Sales Officer can add a dealer");
  return prisma.$transaction(async tx => {
    await lockAdditionalScope(tx, seasonId, officerId);
    const base = await tx.seasonPlan.findFirst({ where: activeSeasonal(seasonId, officerId), select: { id: true } });
    const lockedBase = base && await lockSeasonPlan(tx, base.id);
    if (!base || !lockedBase || lockedBase.status !== "APPROVED" || lockedBase.lifecycleState !== "ACTIVE") throw new ApiError(409, "An active approved Seasonal Plan is required");
    if (!(await eligibleAppointments(tx, officerId)).some(dealer => dealer.id === dealerId)) {
      throw new ApiError(422, "Select an assigned, fully verified Party Planning dealer");
    }
    const existing = await tx.planDealer.findUnique({ where: { seasonPlanId_dealerId: { seasonPlanId: base.id, dealerId } }, include: linesInclude });
    if (existing && hasTarget(existing)) throw new ApiError(409, "This dealer already has a Seasonal Plan target");
    const batches = await tx.seasonPlan.findMany({
      where: { ...baseScope(seasonId, officerId), planningType: ADDITIONAL_TYPE },
      include: { dealers: { select: { dealerId: true } } }, orderBy: { version: "desc" },
    });
    const duplicate = batches.find(batch => batch.dealers.some(dealer => dealer.dealerId === dealerId));
    if (duplicate) throw new ApiError(409, "This dealer is already in Additional Plan");
    // A submitted batch can be reviewed while the officer builds another draft.
    let batchId: string | undefined;
    for (const candidate of batches) {
      if (candidate.lifecycleState !== "ACTIVE" || !editable.includes(candidate.status)) continue;
      const locked = await lockSeasonPlan(tx, candidate.id);
      if (locked && editable.includes(locked.status) && locked.lifecycleState === "ACTIVE") { batchId = candidate.id; break; }
    }
    if (!batchId) {
      const batch = await tx.seasonPlan.create({ data: {
        ...baseScope(seasonId, officerId), planningType: ADDITIONAL_TYPE, version: (batches[0]?.version ?? 0) + 1,
        status: "DRAFT", source: "MANUAL",
      }, select: { id: true } });
      batchId = batch.id;
    }
    const [products, packs] = await Promise.all([
      planningProductsForOfficer(officerId, tx),
      tx.packSize.findMany({ where: { isActive: true, isPlanning: true }, select: { id: true } }),
    ]);
    await tx.planDealer.create({ data: {
      seasonPlanId: batchId, dealerId,
      lines: { create: products.map(product => ({
        productId: product.productId, rateSnapshot: product.rate, nbvPercentSnapshot: product.nbvPercent,
        packs: { create: packs.map(pack => ({ packSizeId: pack.id })) },
      })) },
    } });
    await tx.seasonPlan.update({ where: { id: batchId }, data: { lastSavedAt: new Date() } });
    return { planId: batchId, dealerId };
  }, { timeout: 60_000, maxWait: 10_000 });
}

export async function removeAdditionalDealer(ctx: AuthContext, planId: string, dealerId: string) {
  return prisma.$transaction(async tx => {
    const plan = await lockSeasonPlan(tx, planId);
    if (!plan || plan.planningType !== ADDITIONAL_TYPE) throw new ApiError(404, "Additional Plan not found");
    if (!isPlanOwner(ctx, plan.officerId)) throw new ApiError(403, "Only the plan owner can remove a draft dealer");
    if (plan.lifecycleState !== "ACTIVE" || !editable.includes(plan.status)) {
      throw new ApiError(409, "Only editable additional dealers can be removed");
    }
    await tx.planDealer.deleteMany({ where: { seasonPlanId: planId, dealerId } });
    return { removed: true };
  });
}

/** Copy approved inputs into the real Seasonal Plan, preserving existing monthly allocations and sales. */
async function applyDealerTarget(tx: Tx, parentId: string, source: DealerPlan, preserveExisting: boolean) {
  const existing = await tx.planDealer.findUnique({
    where: { seasonPlanId_dealerId: { seasonPlanId: parentId, dealerId: source.dealerId } }, include: linesInclude,
  });
  if (existing && hasTarget(existing)) {
    if (preserveExisting) return;
    throw new ApiError(409, "A dealer already has a Seasonal Plan target. Review the existing figures before approving.");
  }
  if (!existing) {
    await tx.planDealer.create({ data: {
      seasonPlanId: parentId, dealerId: source.dealerId,
      lines: { create: source.lines.map(line => ({
        productId: line.productId, rateSnapshot: line.rateSnapshot, nbvPercentSnapshot: line.nbvPercentSnapshot,
        inputMode: line.inputMode, inputValue: line.inputValue,
        packs: { create: line.packs.map(pack => ({ packSizeId: pack.packSizeId, quantity: pack.quantity })) },
      })) },
    } });
    return;
  }
  const target = await tx.planDealer.upsert({
    where: { seasonPlanId_dealerId: { seasonPlanId: parentId, dealerId: source.dealerId } },
    create: { seasonPlanId: parentId, dealerId: source.dealerId },
    update: { fromMonthlyPlan: false, noPlan: false, noPlanReason: null },
    select: { id: true },
  });
  if (!source.lines.length) return;
  // Legacy appointments often already seeded empty rows in the original plan. Upsert all line inputs
  // together, retaining the stable line IDs and any attached MonthlyEntry rows.
  await tx.$executeRaw(Prisma.sql`
    INSERT INTO "PlanLine" ("id", "planDealerId", "productId", "rateSnapshot", "nbvPercentSnapshot", "inputMode", "inputValue", "isAdditional", "isAutoAdded")
    VALUES ${Prisma.join(source.lines.map(line => Prisma.sql`
      (${randomUUID()}, ${target.id}, ${line.productId}, ${line.rateSnapshot}, ${line.nbvPercentSnapshot}, ${line.inputMode}, ${line.inputValue}, false, false)`))}
    ON CONFLICT ("planDealerId", "productId") DO UPDATE SET
      "rateSnapshot" = EXCLUDED."rateSnapshot", "nbvPercentSnapshot" = EXCLUDED."nbvPercentSnapshot",
      "inputMode" = EXCLUDED."inputMode", "inputValue" = EXCLUDED."inputValue",
      "isAdditional" = false, "isAutoAdded" = false
  `);
  const lines = await tx.planLine.findMany({
    where: { planDealerId: target.id, productId: { in: source.lines.map(line => line.productId) } },
    select: { id: true, productId: true },
  });
  const byProduct = new Map(lines.map(line => [line.productId, line.id]));
  await tx.planLinePack.deleteMany({ where: { planLineId: { in: lines.map(line => line.id) } } });
  const packs = source.lines.flatMap(line => line.packs.map(pack => ({
    planLineId: byProduct.get(line.productId)!, packSizeId: pack.packSizeId, quantity: pack.quantity,
  })));
  if (packs.length) await tx.planLinePack.createMany({ data: packs });

}

/**
 * If the dealer already made sales while awaiting approval, use the same stored coverage
 * precedence as Territory Plan. Insert missing monthly actuals without overwriting saved allocations
 * or previously published actuals. A later ordinary Sales Upload/Tally refresh remains authoritative.
 */
async function seedRecordedSales(tx: Tx, seasonId: string, parentId: string, dealerIds: string[]) {
  const season = await tx.season.findUnique({ where: { id: seasonId }, select: {
    startMonth: true, startYear: true, endMonth: true, endYear: true,
    months: { select: { id: true, name: true, order: true, calendarMonth: true, calendarYear: true } },
  } });
  if (!season) return;
  const months = new Map(configuredSeasonMonths(season).flatMap(month => {
    const key = monthKey(month);
    return key ? [[key, month.id] as const] : [];
  }));
  if (!months.size) return;
  const [uploads, snapshots] = await Promise.all([
    tx.salesUploadMonth.findMany({ where: { monthKey: { in: [...months.keys()] } }, select: {
      monthKey: true, complete: true, coveredDealerIds: true,
      actuals: { where: { dealerId: { in: dealerIds } }, select: { dealerId: true, productId: true, quantity: true, amount: true } },
    } }),
    salesSyncEnabled() ? tx.tallySalesSnapshot.findMany({
      where: { monthKey: { in: [...months.keys()] }, actualDealerIds: { isEmpty: false } },
      orderBy: [{ observedAt: "desc" }, { id: "desc" }], distinct: ["monthKey"], select: {
        monthKey: true, actualDealerIds: true,
        actuals: { where: { dealerId: { in: dealerIds } }, select: { dealerId: true, productId: true, quantity: true, amount: true } },
      },
    }) : [],
  ]);
  const coverage = new Map(snapshots.map(snapshot => [snapshot.monthKey, new Set(snapshot.actualDealerIds)]));
  const actuals = [
    ...snapshots.flatMap(snapshot => snapshot.actuals.filter(actual => coverage.get(snapshot.monthKey)?.has(actual.dealerId))
      .map(actual => ({ ...actual, monthId: months.get(snapshot.monthKey)! }))),
    ...uploads.flatMap(upload => upload.actuals.filter(actual => (upload.complete || upload.coveredDealerIds.includes(actual.dealerId)) &&
      !coverage.get(upload.monthKey)?.has(actual.dealerId)).map(actual => ({ ...actual, monthId: months.get(upload.monthKey)! }))),
  ];
  if (!actuals.length) return;
  const planDealers = await tx.planDealer.findMany({ where: { seasonPlanId: parentId, dealerId: { in: dealerIds } },
    select: { id: true, dealerId: true, lines: { select: { id: true, productId: true } } } });
  const planByDealer = new Map(planDealers.map(dealer => [dealer.dealerId, dealer] as const));
  const missing = new Map<string, Prisma.PlanLineCreateManyInput>();
  for (const actual of actuals) {
    const dealer = planByDealer.get(actual.dealerId);
    if (dealer && !dealer.lines.some(line => line.productId === actual.productId)) {
      missing.set(JSON.stringify([dealer.id, actual.productId]), { planDealerId: dealer.id, productId: actual.productId, isAutoAdded: true });
    }
  }
  if (missing.size) await tx.planLine.createMany({ data: [...missing.values()], skipDuplicates: true });
  const lines = await tx.planLine.findMany({ where: { planDealer: { seasonPlanId: parentId, dealerId: { in: dealerIds } } },
    select: { id: true, productId: true, planDealer: { select: { dealerId: true } } } });
  const lineByProduct = new Map(lines.map(line => [JSON.stringify([line.planDealer.dealerId, line.productId]), line.id]));
  const entries = actuals.flatMap(actual => {
    const id = lineByProduct.get(JSON.stringify([actual.dealerId, actual.productId]));
    return id ? [{ planLineId: id, seasonMonthId: actual.monthId, saleQty: Math.round(Number(actual.quantity)), saleValue: actual.amount }] : [];
  });
  if (entries.length) await tx.monthlyEntry.createMany({ data: entries, skipDuplicates: true });
}

/** Final approval and integration run in the same transaction, so a retry never adds quantities twice. */
export async function validateAdditionalDealers(tx: Tx, plan: { id: string; seasonId: string; officerId: string }) {
  const dealers = await tx.planDealer.findMany({ where: { seasonPlanId: plan.id }, include: linesInclude });
  const eligible = new Set((await eligibleAppointments(tx, plan.officerId)).map(dealer => dealer.id));
  if (!dealers.length || dealers.some(dealer => !eligible.has(dealer.dealerId) || dealer.noPlan || !hasTarget(dealer))) {
    throw new ApiError(422, "Every additional dealer must remain eligible and have a positive target");
  }
  return dealers;
}

export async function applyAdditionalApproval(tx: Tx, plan: { id: string; seasonId: string; officerId: string }, ctx: AuthContext) {
  const base = await tx.seasonPlan.findFirst({ where: activeSeasonal(plan.seasonId, plan.officerId), select: { id: true } });
  const lockedBase = base && await lockSeasonPlan(tx, base.id);
  if (!base || !lockedBase || lockedBase.status !== "APPROVED" || lockedBase.lifecycleState !== "ACTIVE") throw new ApiError(409, "An active approved Seasonal Plan is required");
  const dealers = await validateAdditionalDealers(tx, plan);
  for (const dealer of dealers) await applyDealerTarget(tx, base.id, dealer, false);
  await seedRecordedSales(tx, plan.seasonId, base.id, dealers.map(dealer => dealer.dealerId));
  await tx.seasonPlan.update({ where: { id: base.id }, data: { lastSavedAt: new Date() } });
  await tx.approvalAction.create({ data: {
    seasonPlanId: base.id, actorId: ctx.userId, action: "APPROVE", fromStatus: "APPROVED", toStatus: "APPROVED",
    remarks: `Added ${dealers.length} dealer(s) from approved Additional Plan batch ${plan.id}.`,
  } });
}

/** A seasonal revision created before a supplement was approved must inherit the approved target. */
export async function carryAdditionalTargets(tx: Tx, plan: { id: string; seasonId: string; officerId: string }) {
  const batches = await tx.seasonPlan.findMany({
    where: { ...baseScope(plan.seasonId, plan.officerId), planningType: ADDITIONAL_TYPE, status: "APPROVED" },
    include: { dealers: { include: linesInclude } },
  });
  const dealerIds = [...new Set(batches.flatMap(batch => batch.dealers.map(dealer => dealer.dealerId)))];
  const owners = await getCurrentOwnerByDealer(dealerIds, tx);
  for (const batch of batches) {
    for (const dealer of batch.dealers) {
      if (owners.get(dealer.dealerId) === plan.officerId) await applyDealerTarget(tx, plan.id, dealer, true);
    }
  }
}
