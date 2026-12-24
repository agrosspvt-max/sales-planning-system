import "server-only";
import { randomUUID } from "node:crypto";
import { Prisma, PlanStatus, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { type AuthContext } from "@/lib/http";
import { getOfficerScope, isPlanOwner, getCurrentOwnerByDealer } from "@/lib/scope";
import { planningProductsForOfficer } from "@/features/users/catalogue.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import { isAdministrativeRole, hasAdminPermission } from "@/features/accounts/permissions";
import { salesSyncEnabled } from "@/features/tally/rollout";
import { configuredSeasonMonths, monthKey } from "./group-report-period";
import { lockMonthlyPlan, lockSeasonPlan } from "@/lib/plan-row-lock.server";
import { labeledError } from "@/features/labels/labeled-error";
import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import { SEASON_MONTH_ORDER } from "@/lib/season-calendar";
import { isQuantityMode, type PlanningMode } from "@/lib/calc";
import type { StoredSeasonalLine } from "@/lib/seasonal-line";
import {
  changesMonth, changesSeason, monthState, requestMode, round4, sameUnit, seasonalChange, storedValue, valueInMode,
  type DealerType, type MonthState, type RequestIssue, type RequestPlanType,
} from "@/lib/additional-plan";

/**
 * Additional Plan: a Sales Officer asks for additions to an approved plan.
 *
 * Each request is a SeasonPlan row (planningType ADDITIONAL, never the active version, so no report counts it) that reuses the seasonal
 * submission, approval, history and notification flow. Its lines hold only the requested ADDITIONS. The official Seasonal Plan or month is
 * changed once, inside the final approval's transaction, by exactly those additions.
 */
export const ADDITIONAL_TYPE = "ADDITIONAL";
type Tx = Prisma.TransactionClient;
type Plan = { id: string; seasonId: string; officerId: string };
const editable: PlanStatus[] = ["DRAFT", "RETURNED", "REJECTED"];
const REQUEST_TRANSACTION = { timeout: 60_000, maxWait: 10_000 } as const;
const num = (v: unknown) => (v == null ? 0 : Number(String(v)));
const err = (code: string) => `sales_planning.additional.error.${code}` as Parameters<typeof labeledError>[1];
const issueError = (issue: RequestIssue) => labeledError(422, err(issue.code), issue.vars);

/** A verified appointment is recorded in the existing append-only Party Planning history. */
const verifiedAppointment: Prisma.PartyMonthlyPlanWhereInput = {
  approvalStatus: "APPROVED",
  opStatus: "APPOINTED",
  appointedDealerId: { not: null },
  statusEvents: { some: {
    newStatus: "APPOINTED",
    receivedInfo: { path: ["additionalPlanVerified"], equals: true },
  } },
};
const activeSeasonal = (seasonId: string, officerId: string): Prisma.SeasonPlanWhereInput => ({
  seasonId, officerId, planningType: "SEASONAL", status: "APPROVED",
  isActiveVersion: true, lifecycleState: "ACTIVE", season: { status: "OPEN" },
});

/** Serialize requests and approvals for the same officer and season, including seasonal revisions. */
export async function lockAdditionalScope(tx: Tx, seasonId: string, officerId: string) {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"additional-plan:" + seasonId}), hashtext(${officerId}))`;
}

/* ------------------------------- Request type ------------------------------ */

interface RequestMeta { dealerType: DealerType; planType: RequestPlanType; seasonMonthId: string | null; monthName: string | null; approvedFrom: unknown }
/** A request made before the request types existed asked for a new dealer's first seasonal targets. */
const LEGACY_REQUEST: RequestMeta = { dealerType: "NEW", planType: "SEASONAL", seasonMonthId: null, monthName: null, approvedFrom: null };
const metaSelect = { dealerType: true, planType: true, seasonMonthId: true, monthName: true, approvedFrom: true } as const;
const asMeta = (row: Prisma.AdditionalRequestGetPayload<{ select: typeof metaSelect }> | null): RequestMeta =>
  row ? { ...row, dealerType: row.dealerType as DealerType, planType: row.planType as RequestPlanType } : LEGACY_REQUEST;
const loadMeta = async (db: Tx, planId: string) => asMeta(await db.additionalRequest.findUnique({ where: { seasonPlanId: planId }, select: metaSelect }));

/* ------------------------------ Eligible dealers --------------------------- */

/**
 * New dealers: converted through an approved Party Planning appointment, with conversion, documents and security deposit verified, active,
 * and assigned to this officer now. The appointment may come from any season and may have been made under a previous officer.
 */
async function eligibleAppointments(db: Tx, officerId: string | null, verified = true) {
  const rows = await db.partyMonthlyPlan.findMany({
    where: { ...verifiedAppointment, ...(verified ? {} : { statusEvents: { none: verifiedAppointment.statusEvents!.some } }),
      appointedDealer: { status: "ACTIVE", isActive: true, deletedAt: null, ...(officerId ? { assignments: { some: { officerId, effectiveTo: null } } } : {}) } },
    select: { id: true, appointedDealer: { select: { id: true, name: true } } },
  });
  const dealers = [...new Map(rows.flatMap(row => row.appointedDealer ? [[row.appointedDealer.id, { ...row.appointedDealer, appointmentId: row.id }] as const] : [])).values()];
  const owners = await getCurrentOwnerByDealer(dealers.map(dealer => dealer.id), db);
  return dealers.map(dealer => ({ ...dealer, officerId: owners.get(dealer.id) ?? null })).filter(dealer => !officerId || dealer.officerId === officerId);
}

interface PlanDealerRow { dealerId: string; name: string; hasSeasonal: boolean; hasMonthly: boolean; appointed: boolean }
/** The officer's current, plannable dealers on an official plan, with whether each already holds a target there. */
async function planDealers(db: Tx, planId: string, officerId: string): Promise<PlanDealerRow[]> {
  const rows = await db.$queryRaw<PlanDealerRow[]>(Prisma.sql`
    SELECT d."dealerId", dl."name",
      (NOT d."noPlan" AND EXISTS (SELECT 1 FROM "PlanLine" l WHERE l."planDealerId" = d."id" AND CASE
        WHEN l."inputMode" IS NOT NULL AND l."inputMode" <> 'PACK_SIZE' THEN COALESCE(l."inputValue", 0) > 0
        ELSE EXISTS (SELECT 1 FROM "PlanLinePack" k WHERE k."planLineId" = l."id" AND k."quantity" > 0) END)) AS "hasSeasonal",
      EXISTS (SELECT 1 FROM "PlanLine" l JOIN "MonthlyEntry" e ON e."planLineId" = l."id"
        WHERE l."planDealerId" = d."id" AND (e."planQty" > 0 OR COALESCE(e."planValue", 0) > 0)) AS "hasMonthly",
      EXISTS (SELECT 1 FROM "PartyMonthlyPlan" a WHERE a."appointedDealerId" = d."dealerId") AS "appointed"
    FROM "PlanDealer" d JOIN "Dealer" dl ON dl."id" = d."dealerId"
    WHERE d."seasonPlanId" = ${planId} AND dl."isActive" AND dl."deletedAt" IS NULL AND dl."status" <> 'DEFAULTER'`);
  const owners = await getCurrentOwnerByDealer(rows.map(row => row.dealerId), db);
  return rows.filter(row => owners.get(row.dealerId) === officerId);
}
/**
 * Existing dealers. A Party Planning dealer whose row is still empty is not one: it goes through New Dealer, so an unverified appointment
 * cannot get its first target here.
 */
const isExistingDealer = (planType: RequestPlanType) => (dealer: PlanDealerRow) =>
  dealer.hasSeasonal || !dealer.appointed || (planType === "MONTHLY" && dealer.hasMonthly);

/**
 * Dealers handed over from another Sales Officer who are not on this officer's plan yet. They are existing dealers of the company, so they take an
 * addition like one. A dealer from Party Planning is left out: it goes through New Dealer, where its verification is checked.
 */
async function movedDealers(db: Tx, planId: string, officerId: string) {
  const rows = await db.$queryRaw<{ dealerId: string; name: string }[]>(Prisma.sql`
    SELECT dl."id" AS "dealerId", dl."name" FROM "Dealer" dl
    WHERE dl."isActive" AND dl."deletedAt" IS NULL AND dl."status" = 'ACTIVE'
      AND EXISTS (SELECT 1 FROM "DealerAssignment" a WHERE a."dealerId" = dl."id" AND a."officerId" = ${officerId} AND a."effectiveTo" IS NULL)
      AND EXISTS (SELECT 1 FROM "DealerAssignment" a WHERE a."dealerId" = dl."id" AND a."officerId" <> ${officerId})
      AND NOT EXISTS (SELECT 1 FROM "PlanDealer" d WHERE d."seasonPlanId" = ${planId} AND d."dealerId" = dl."id")
      AND NOT EXISTS (SELECT 1 FROM "PartyMonthlyPlan" m WHERE m."appointedDealerId" = dl."id")`);
  const owners = await getCurrentOwnerByDealer(rows.map(row => row.dealerId), db);
  return rows.filter(row => owners.get(row.dealerId) === officerId);
}
/** Every dealer an Existing Dealer request may use on this plan. */
async function existingDealers(db: Tx, planId: string, officerId: string, planType: RequestPlanType): Promise<{ id: string; name: string }[]> {
  const [planned, moved] = await Promise.all([planDealers(db, planId, officerId), movedDealers(db, planId, officerId)]);
  return [...planned.filter(isExistingDealer(planType)), ...moved].map(dealer => ({ id: dealer.dealerId, name: dealer.name }));
}

/** A request that also raises the season target follows the season's rule: the dealer has to be on the active version. */
const existingFor = (db: Tx, target: Target, officerId: string, planType: RequestPlanType) =>
  existingDealers(db, changesSeason(planType) ? target.basePlanId : target.planId, officerId, planType);

/* ------------------------------ Official target ---------------------------- */

/**
 * The Monthly Plan a month's additions go into: the approved one. A seasonal revision leaves approved months on the version they were made for, so
 * that may be an older version, even if a draft of the same month was started on the active one.
 */
async function monthlyPlansByMonth(db: Tx, seasonId: string, officerId: string) {
  const plans = await db.monthlyPlan.findMany({
    where: { lifecycleState: "ACTIVE", seasonPlan: { seasonId, officerId, planningType: "SEASONAL", lifecycleState: "ACTIVE" } },
    select: { id: true, seasonMonthId: true, seasonPlanId: true, status: true, seasonPlan: { select: { isActiveVersion: true, version: true } } },
  });
  plans.sort((a, b) => Number(b.status === "APPROVED") - Number(a.status === "APPROVED") || Number(b.seasonPlan.isActiveVersion) - Number(a.seasonPlan.isActiveVersion) || b.seasonPlan.version - a.seasonPlan.version);
  const byMonth = new Map<string, (typeof plans)[number]>();
  for (const plan of plans) if (!byMonth.has(plan.seasonMonthId)) byMonth.set(plan.seasonMonthId, plan);
  return byMonth;
}

type Target = { /** the active version, which holds the season target */ basePlanId: string; /** the version the additions are compared with: the month's, or the active one */ planId: string;
  monthlyPlanId: string | null; monthId: string | null; mode: PlanningMode;
  /** which version holds each planned month (monthly requests) */
  monthPlans: Map<string, string> };
async function resolveTarget(db: Tx, seasonId: string, officerId: string, meta: Pick<RequestMeta, "planType" | "seasonMonthId" | "monthName">): Promise<{ target: Target } | { issue: RequestIssue }> {
  const base = await db.seasonPlan.findFirst({ where: activeSeasonal(seasonId, officerId), select: { id: true, season: { select: { seasonalMode: true, monthlyMode: true } } } });
  if (!base) return { issue: { code: "seasonal_required", vars: {} } };
  const mode = requestMode(meta.planType, base.season.seasonalMode as PlanningMode, base.season.monthlyMode as PlanningMode);
  if (meta.planType === "SEASONAL") return { target: { basePlanId: base.id, planId: base.id, monthlyPlanId: null, monthId: null, mode, monthPlans: new Map() } };
  if (meta.planType === "BOTH" && !sameUnit(base.season.seasonalMode as PlanningMode, base.season.monthlyMode as PlanningMode)) return { issue: { code: "units_differ", vars: {} } };
  const month = meta.seasonMonthId ? await db.seasonMonth.findFirst({ where: { id: meta.seasonMonthId, seasonId }, select: { id: true, name: true, status: true } }) : null;
  const vars = { month: month?.name ?? meta.monthName ?? "" };
  if (!month || month.status !== "OPEN") return { issue: { code: "month_closed", vars } };
  const months = await monthlyPlansByMonth(db, seasonId, officerId);
  const monthly = months.get(month.id);
  if (monthState(true, monthly?.status ?? null) !== "AVAILABLE") return { issue: { code: "month_not_approved", vars } };
  return { target: { basePlanId: base.id, planId: monthly!.seasonPlanId, monthlyPlanId: monthly!.id, monthId: month.id, mode, monthPlans: new Map([...months].map(([id, plan]) => [id, plan.seasonPlanId])) } };
}

const officialLineSelect = {
  id: true, productId: true, rateSnapshot: true, nbvPercentSnapshot: true, inputMode: true, inputValue: true,
  product: { select: { rate: true, nbvPercent: true, isActive: true } },
  packs: { select: { packSizeId: true, quantity: true } },
  monthlyEntries: { select: { seasonMonthId: true, planQty: true, planValue: true, saleQty: true, saleValue: true } },
} satisfies Prisma.PlanLineSelect;
type OfficialRow = Prisma.PlanLineGetPayload<{ select: typeof officialLineSelect }>;
interface OfficialLine {
  id: string; productActive: boolean; stored: StoredSeasonalLine;
  /** the current approved figure this request adds to, in the request's unit (null: stored in a unit that cannot be compared) */
  current: number | null; packs: Record<string, number>;
  seasonTarget: number; seasonSales: number; monthSales: number;
}
function officialLine(row: OfficialRow, noPlan: boolean, target: Pick<Target, "monthId" | "mode">): OfficialLine {
  // A dealer marked No Plan keeps earlier quantities on file, but none of them is an approved target.
  const packs = noPlan ? {} : Object.fromEntries(row.packs.map(pack => [pack.packSizeId, pack.quantity]));
  const stored: StoredSeasonalLine = {
    inputMode: row.inputMode === "PACK_SIZE" ? null : row.inputMode as PlanningMode | null, inputValue: noPlan ? 0 : num(row.inputValue), packs,
    rate: num(row.rateSnapshot ?? row.product.rate), nbvPercent: num(row.nbvPercentSnapshot ?? row.product.nbvPercent),
  };
  const quantity = isQuantityMode(target.mode);
  const plan = (e: OfficialRow["monthlyEntries"][number]) => quantity ? e.planQty : num(e.planValue);
  const sale = (e: OfficialRow["monthlyEntries"][number]) => quantity ? num(e.saleQty) : num(e.saleValue);
  const month = target.monthId ? row.monthlyEntries.find(e => e.seasonMonthId === target.monthId) : undefined;
  const seasonal = valueInMode(stored, target.mode);
  return {
    id: row.id, productActive: row.product.isActive, stored, packs,
    current: target.monthId ? (month ? plan(month) : 0) : seasonal,
    seasonTarget: seasonal ?? 0, monthSales: month ? sale(month) : 0,
    seasonSales: row.monthlyEntries.reduce((sum, e) => sum + sale(e), 0),
  };
}
type Official = Map<string, Map<string, OfficialLine>>;
async function loadOfficial(db: Tx, target: Pick<Target, "planId" | "monthId" | "mode">, dealerIds: string[]): Promise<Official> {
  if (!dealerIds.length) return new Map();
  const rows = await db.planDealer.findMany({ where: { seasonPlanId: target.planId, dealerId: { in: dealerIds } }, select: { dealerId: true, noPlan: true, lines: { select: officialLineSelect } } });
  return new Map(rows.map(dealer => [dealer.dealerId, new Map(dealer.lines.map(line => [line.productId, officialLine(line, dealer.noPlan, target)]))]));
}

type SeasonContext = Map<string, { seasonTarget: number; plannedAllMonths: number }>;
/**
 * The season target and the planned months beside a monthly request, by dealer and product. After a seasonal revision these are spread over
 * versions: the target is the active version's, and each month's plan is read from the version that holds that month.
 */
async function seasonContext(db: Tx, target: Target, dealerIds: string[]): Promise<SeasonContext> {
  const out: SeasonContext = new Map();
  if (!target.monthId || !dealerIds.length) return out;
  const planIds = [...new Set([target.basePlanId, target.planId, ...target.monthPlans.values()])];
  const rows = await db.planDealer.findMany({ where: { seasonPlanId: { in: planIds }, dealerId: { in: dealerIds } }, select: { seasonPlanId: true, dealerId: true, noPlan: true, lines: { select: officialLineSelect } } });
  const quantity = isQuantityMode(target.mode);
  for (const dealer of rows) for (const line of dealer.lines) {
    const key = figureKey(dealer.dealerId, line.productId);
    const sums = out.get(key) ?? { seasonTarget: 0, plannedAllMonths: 0 };
    if (dealer.seasonPlanId === target.basePlanId) sums.seasonTarget = officialLine(line, dealer.noPlan, target).seasonTarget;
    for (const entry of line.monthlyEntries) if ((target.monthPlans.get(entry.seasonMonthId) ?? target.basePlanId) === dealer.seasonPlanId) sums.plannedAllMonths += quantity ? entry.planQty : num(entry.planValue);
    out.set(key, sums);
  }
  return out;
}

/* ------------------------------ Requested figures -------------------------- */

const requestInclude = { dealer: { select: { name: true } }, lines: { include: { packs: true, product: { select: { name: true } } } } } satisfies Prisma.PlanDealerInclude;
type RequestDealer = Prisma.PlanDealerGetPayload<{ include: typeof requestInclude }>;
type RequestLine = Omit<RequestDealer["lines"][number], "product">;
const addition = (line: Pick<RequestLine, "inputMode" | "inputValue" | "packs" | "rateSnapshot" | "nbvPercentSnapshot">): StoredSeasonalLine => ({
  inputMode: line.inputMode === "PACK_SIZE" ? null : line.inputMode as PlanningMode | null, inputValue: num(line.inputValue),
  packs: Object.fromEntries(line.packs.filter(pack => pack.quantity > 0).map(pack => [pack.packSizeId, pack.quantity])),
  rate: num(line.rateSnapshot), nbvPercent: num(line.nbvPercentSnapshot),
});
const asked = <L extends Pick<RequestLine, "inputMode" | "inputValue" | "packs" | "rateSnapshot" | "nbvPercentSnapshot">>(dealer: { lines: L[] }) => dealer.lines.filter(line => storedValue(addition(line)) > 0);

/** What the officer's other requests, already waiting for approval, add to the same target. */
async function waitingElsewhere(db: Tx, plan: Plan, meta: RequestMeta, target: Target, dealerIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!dealerIds.length) return out;
  const sameTarget: Prisma.SeasonPlanWhereInput[] = [
    ...(changesMonth(meta.planType) ? [{ additionalRequest: { is: { planType: { in: ["MONTHLY", "BOTH"] }, seasonMonthId: meta.seasonMonthId } } }] : []),
    ...(changesSeason(meta.planType) ? [{ additionalRequest: { is: { planType: { in: ["SEASONAL", "BOTH"] } } } }, { additionalRequest: { is: null } }] : []),
  ];
  const dealers = await db.planDealer.findMany({
    where: { dealerId: { in: dealerIds }, seasonPlan: { id: { not: plan.id }, seasonId: plan.seasonId, officerId: plan.officerId, planningType: ADDITIONAL_TYPE, lifecycleState: "ACTIVE", status: { in: ["PENDING_RM", "PENDING_ADMIN"] }, OR: sameTarget } },
    select: { dealerId: true, lines: { where: { OR: [{ inputValue: { gt: 0 } }, { packs: { some: { quantity: { gt: 0 } } } }] }, select: { productId: true, inputMode: true, inputValue: true, rateSnapshot: true, nbvPercentSnapshot: true, packs: true } } },
  });
  for (const dealer of dealers) for (const line of asked(dealer)) {
    const key = figureKey(dealer.dealerId, line.productId);
    out.set(key, round4((out.get(key) ?? 0) + (valueInMode(addition(line), target.mode) ?? 0)));
  }
  return out;
}

interface Evaluation { issues: RequestIssue[]; target: Target | null; dealers: RequestDealer[]; official: Official }
/**
 * Everything that must hold for a request to take effect, checked when the request is opened, submitted and approved. `complete` also requires
 * the entries to be finished (at least one addition, and one for every new dealer).
 */
async function evaluate(db: Tx, plan: Plan, meta: RequestMeta, complete: boolean): Promise<Evaluation> {
  const [resolved, dealers] = await Promise.all([
    resolveTarget(db, plan.seasonId, plan.officerId, meta),
    db.planDealer.findMany({ where: { seasonPlanId: plan.id }, include: requestInclude }),
  ]);
  if ("issue" in resolved) return { issues: [resolved.issue], target: null, dealers, official: new Map() };
  const { target } = resolved;
  const issues: RequestIssue[] = [];
  const dealerIds = dealers.map(dealer => dealer.dealerId);
  const official = await loadOfficial(db, target, dealerIds);
  // A request for both is shown beside the month's figures; whether it can be added to the season target is checked against the active version.
  const seasonal = meta.planType === "BOTH" ? await loadOfficial(db, { planId: target.basePlanId, monthId: null, mode: target.mode }, dealerIds) : official;
  const requested = dealers.filter(dealer => asked(dealer).length > 0);
  const aliases = await loadDealerAliasNameMap(dealers.map(dealer => dealer.dealerId));
  const names = (list: RequestDealer[]) => ({ dealers: list.map(dealer => aliases.get(dealer.dealerId) ?? dealer.dealer.name).sort().join(", ") });

  if (meta.dealerType === "NEW") {
    const eligible = new Set((await eligibleAppointments(db, plan.officerId)).map(dealer => dealer.id));
    const refused = dealers.filter(dealer => !eligible.has(dealer.dealerId));
    if (refused.length) issues.push({ code: "dealer_unverified", vars: names(refused) });
    const empty = dealers.filter(dealer => !requested.includes(dealer));
    if (complete && empty.length) issues.push({ code: "dealer_empty", vars: names(empty) });
  } else {
    const eligible = new Set((await existingFor(db, target, plan.officerId, meta.planType)).map(dealer => dealer.id));
    const refused = requested.filter(dealer => !eligible.has(dealer.dealerId));
    if (refused.length) issues.push({ code: "dealer_unavailable", vars: names(refused) });
  }
  if (complete && !requested.length) issues.push({ code: "nothing_requested", vars: {} });

  const catalogue = new Set((await planningProductsForOfficer(plan.officerId, db)).map(product => product.productId));
  const unavailable = new Set<string>(), mismatched = new Set<string>();
  let modeChanged = false;
  for (const dealer of requested) for (const line of asked(dealer)) {
    const current = official.get(dealer.dealerId)?.get(line.productId);
    // An increase of a product already planned stays possible after it leaves the catalogue; a new product must be in it.
    if (!catalogue.has(line.productId) && !(current?.productActive && current.current !== 0)) unavailable.add(line.product.name);
    if (changesMonth(meta.planType) && (line.inputMode ?? "PACK_SIZE") !== target.mode) modeChanged = true;
    else if (changesSeason(meta.planType) && !seasonalChange(seasonal.get(dealer.dealerId)?.get(line.productId)?.stored ?? null, addition(line))) mismatched.add(line.product.name);
  }
  const products = (set: Set<string>) => ({ products: [...set].sort().join(", ") });
  if (unavailable.size) issues.push({ code: "product_unavailable", vars: products(unavailable) });
  if (mismatched.size) issues.push({ code: "mode_mismatch", vars: products(mismatched) });
  if (modeChanged) issues.push({ code: "month_mode_changed", vars: {} });
  return { issues, target, dealers, official };
}

/* ---------------------------------- Lists ---------------------------------- */

/** Every request in the caller's scope, closed seasons included so their history stays readable; the page splits them into Draft, Submitted and Approved. */
export async function listAdditionalRequests(ctx: AuthContext) {
  const scope = await getOfficerScope(ctx);
  const plans = await prisma.seasonPlan.findMany({
    where: { planningType: ADDITIONAL_TYPE, lifecycleState: "ACTIVE", officerId: scope.all ? undefined : { in: scope.ids } },
    select: {
      id: true, version: true, status: true, seasonId: true, officerId: true, lastSavedAt: true, submittedAt: true, approvedAt: true, updatedAt: true,
      season: { select: { name: true, year: true, status: true } }, officer: { select: { name: true, territory: true, group: { select: { name: true } } } },
      additionalRequest: { select: metaSelect },
      dealers: { select: { id: true, dealerId: true, dealer: { select: { name: true } } } },
    },
    orderBy: { updatedAt: "desc" },
  });
  // Opening an existing dealer only looks at its figures, so a request is named by the dealers it actually changes.
  const requested = plans.length ? await prisma.$queryRaw<{ id: string }[]>(Prisma.sql`
    SELECT DISTINCT l."planDealerId" AS "id" FROM "PlanLine" l JOIN "PlanDealer" d ON d."id" = l."planDealerId"
    WHERE d."seasonPlanId" = ANY(${plans.map(plan => plan.id)}::text[])
      AND (COALESCE(l."inputValue", 0) > 0 OR EXISTS (SELECT 1 FROM "PlanLinePack" k WHERE k."planLineId" = l."id" AND k."quantity" > 0))`) : [];
  const changed = new Set(requested.map(row => row.id));
  const aliases = await loadDealerAliasNameMap([...new Set(plans.flatMap(plan => plan.dealers.map(dealer => dealer.dealerId)))]);
  return plans.map(plan => {
    const meta = asMeta(plan.additionalRequest);
    const named = plan.dealers.filter(dealer => changed.has(dealer.id));
    return {
      id: plan.id, version: plan.version, status: plan.status, seasonId: plan.seasonId, seasonName: `${plan.season.name} ${plan.season.year}`, seasonOpen: plan.season.status === "OPEN",
      officerId: plan.officerId, officerName: plan.officer.name, state: plan.officer.group?.name ?? null, territory: plan.officer.territory,
      dealerType: meta.dealerType, planType: meta.planType, monthName: meta.monthName,
      dealers: (named.length ? named : plan.dealers).map(dealer => ({ id: dealer.dealerId, name: aliases.get(dealer.dealerId) ?? dealer.dealer.name })).sort((a, b) => a.name.localeCompare(b.name)),
      lastSavedAt: plan.lastSavedAt.toISOString(), submittedAt: plan.submittedAt?.toISOString() ?? null, approvedAt: plan.approvedAt?.toISOString() ?? null,
      updatedAt: plan.updatedAt.toISOString(),
    };
  });
}

/** What the caller may create: their open seasons with an active approved Seasonal Plan, and each month's state. */
export async function additionalRequestOptions(ctx: AuthContext) {
  if (ctx.role !== Role.SALES_OFFICER && ctx.role !== Role.REGIONAL_MANAGER) return { seasons: [] };
  const plans = await prisma.seasonPlan.findMany({
    where: { ...activeSeasonal("", ctx.userId), seasonId: undefined },
    select: { seasonId: true, season: { select: { name: true, year: true, seasonalMode: true, monthlyMode: true, months: { orderBy: SEASON_MONTH_ORDER, select: { id: true, name: true, status: true } } } } },
    orderBy: { approvedAt: "desc" },
  });
  return { seasons: await Promise.all(plans.map(async plan => {
    const monthly = await monthlyPlansByMonth(prisma, plan.seasonId, ctx.userId);
    return {
      id: plan.seasonId, name: `${plan.season.name} ${plan.season.year}`,
      /** whether one request can go into a month and the season target */
      both: sameUnit(plan.season.seasonalMode as PlanningMode, plan.season.monthlyMode as PlanningMode),
      months: plan.season.months.map((month): { id: string; name: string; state: MonthState } => ({ id: month.id, name: month.name, state: monthState(month.status === "OPEN", monthly.get(month.id)?.status ?? null) })),
    };
  })) };
}

/** Older appointments whose completion was never verified; an administrator verifies them here so the dealer becomes selectable. */
export async function unverifiedAppointments(ctx: AuthContext) {
  if (!isAdministrativeRole(ctx.role) || !hasAdminPermission(ctx, "partyPlanning", "approve")) return [];
  const dealers = await eligibleAppointments(prisma, null, false);
  const [aliases, officers] = await Promise.all([
    loadDealerAliasNameMap(dealers.map(dealer => dealer.id)),
    prisma.user.findMany({ where: { id: { in: dealers.flatMap(dealer => dealer.officerId ? [dealer.officerId] : []) } }, select: { id: true, name: true } }),
  ]);
  const officerName = new Map(officers.map(officer => [officer.id, officer.name]));
  return dealers.map(dealer => ({ id: dealer.id, name: aliases.get(dealer.id) ?? dealer.name, appointmentId: dealer.appointmentId, officerName: officerName.get(dealer.officerId ?? "") ?? null }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

/* ------------------------------ Create and edit ---------------------------- */

export async function createAdditionalRequest(ctx: AuthContext, input: { seasonId: string; dealerType: DealerType; planType: RequestPlanType; seasonMonthId?: string | null }) {
  if (!isPlanOwner(ctx, ctx.userId)) throw labeledError(403, "sales_planning.additional.error.owner_only_add");
  const officerId = ctx.userId, { seasonId } = input;
  const seasonMonthId = changesMonth(input.planType) ? input.seasonMonthId ?? null : null;
  if (changesMonth(input.planType) && !seasonMonthId) throw labeledError(422, "sales_planning.additional.error.month_required");
  return prisma.$transaction(async tx => {
    await lockAdditionalScope(tx, seasonId, officerId);
    const resolved = await resolveTarget(tx, seasonId, officerId, { planType: input.planType, seasonMonthId, monthName: null });
    if ("issue" in resolved) throw issueError(resolved.issue);
    // The same choices again reopen a draft that was never started, instead of leaving another empty one behind.
    const unused = await tx.seasonPlan.findFirst({
      where: { seasonId, officerId, planningType: ADDITIONAL_TYPE, status: "DRAFT", lifecycleState: "ACTIVE", dealers: { none: {} },
        additionalRequest: { is: { dealerType: input.dealerType, planType: input.planType, seasonMonthId } } },
      select: { id: true },
    });
    if (unused) return { planId: unused.id };
    const [last, month] = await Promise.all([
      tx.seasonPlan.aggregate({ where: { seasonId, officerId, planningType: ADDITIONAL_TYPE }, _max: { version: true } }),
      seasonMonthId ? tx.seasonMonth.findUnique({ where: { id: seasonMonthId }, select: { name: true } }) : null,
    ]);
    const plan = await tx.seasonPlan.create({ data: {
      seasonId, officerId, planningType: ADDITIONAL_TYPE, version: (last._max.version ?? 0) + 1, status: "DRAFT", source: "MANUAL",
      additionalRequest: { create: { dealerType: input.dealerType, planType: input.planType, seasonMonthId, monthName: month?.name ?? null } },
    }, select: { id: true } });
    return { planId: plan.id };
  }, REQUEST_TRANSACTION);
}

async function editableRequest(tx: Tx, ctx: AuthContext, planId: string, refused: "owner_only_add" | "owner_only_remove") {
  const plan = await lockSeasonPlan(tx, planId);
  if (!plan || plan.planningType !== ADDITIONAL_TYPE) throw labeledError(404, "sales_planning.additional.error.not_found");
  if (!isPlanOwner(ctx, plan.officerId)) throw labeledError(403, err(refused));
  if (plan.lifecycleState !== "ACTIVE" || !editable.includes(plan.status)) throw labeledError(409, "sales_planning.additional.error.not_removable");
  return plan;
}

/** The dealers this request may use. */
async function candidateDealers(db: Tx, plan: Pick<Plan, "seasonId" | "officerId">, meta: RequestMeta): Promise<{ id: string; name: string }[]> {
  const resolved = await resolveTarget(db, plan.seasonId, plan.officerId, meta);
  if ("issue" in resolved) return [];
  if (meta.dealerType === "EXISTING") return existingFor(db, resolved.target, plan.officerId, meta.planType);
  // New until the first seasonal target: an empty row, or an approved monthly-only addition, does not end that.
  const planned = new Set((await planDealers(db, resolved.target.basePlanId, plan.officerId)).filter(dealer => dealer.hasSeasonal).map(dealer => dealer.dealerId));
  return (await eligibleAppointments(db, plan.officerId)).filter(dealer => !planned.has(dealer.id));
}

export async function requestDealerOptions(ctx: AuthContext, planId: string) {
  const plan = await prisma.seasonPlan.findFirst({ where: inOpenPlanningPeriod("seasonPlan", { id: planId, planningType: ADDITIONAL_TYPE }), select: { seasonId: true, officerId: true, additionalRequest: { select: metaSelect } } });
  if (!plan || !isPlanOwner(ctx, plan.officerId)) throw labeledError(404, "sales_planning.additional.error.not_found");
  const dealers = await candidateDealers(prisma, plan, asMeta(plan.additionalRequest));
  const aliases = await loadDealerAliasNameMap(dealers.map(dealer => dealer.id));
  return dealers.map(dealer => ({ id: dealer.id, name: aliases.get(dealer.id) ?? dealer.name })).sort((a, b) => a.name.localeCompare(b.name));
}

/** Open a dealer on the request: its official products and the catalogue, each with a zero addition. */
export async function addAdditionalDealer(ctx: AuthContext, planId: string, dealerId: string) {
  return prisma.$transaction(async tx => {
    const plan = await editableRequest(tx, ctx, planId, "owner_only_add");
    const present = await tx.planDealer.findUnique({ where: { seasonPlanId_dealerId: { seasonPlanId: planId, dealerId } }, select: { id: true } });
    if (present) return { planId, dealerId };
    const meta = await loadMeta(tx, planId);
    const resolved = await resolveTarget(tx, plan.seasonId, plan.officerId, meta);
    if ("issue" in resolved) throw issueError(resolved.issue);
    if (!(await candidateDealers(tx, plan, meta)).some(dealer => dealer.id === dealerId)) {
      throw labeledError(422, meta.dealerType === "NEW" ? "sales_planning.additional.error.not_eligible" : "sales_planning.additional.error.not_existing");
    }
    const [products, official] = await Promise.all([planningProductsForOfficer(plan.officerId, tx), loadOfficial(tx, resolved.target, [dealerId])]);
    const lines = new Map(products.map(product => [product.productId, { rate: product.rate, nbvPercent: product.nbvPercent }]));
    for (const [productId, line] of official.get(dealerId) ?? []) {
      // The approved line keeps its own price; a product already planned stays available even if it has left the catalogue.
      const planned = !!line.current || line.seasonTarget > 0;
      if (planned ? line.productActive : changesMonth(meta.planType) && lines.has(productId)) lines.set(productId, line.stored);
    }
    const created = await tx.planDealer.create({ data: { seasonPlanId: planId, dealerId }, select: { id: true } });
    await tx.planLine.createMany({ data: [...lines].map(([productId, price]) => ({ planDealerId: created.id, productId, rateSnapshot: price.rate, nbvPercentSnapshot: price.nbvPercent })) });
    await tx.seasonPlan.update({ where: { id: planId }, data: { lastSavedAt: new Date() } });
    return { planId, dealerId };
  }, REQUEST_TRANSACTION);
}

export async function removeAdditionalDealer(ctx: AuthContext, planId: string, dealerId: string) {
  return prisma.$transaction(async tx => {
    await editableRequest(tx, ctx, planId, "owner_only_remove");
    await tx.planDealer.deleteMany({ where: { seasonPlanId: planId, dealerId } });
    return { removed: true };
  });
}

/* ------------------------------- Request detail ---------------------------- */

/** What an approved request was added to, kept so its figures still read as they were approved after the plan changes again. */
type ApprovedFrom = Record<string, { current: number | null; packs: Record<string, number>; rate: number; nbvPercent: number }>;
const figureKey = (dealerId: string, productId: string) => `${dealerId}|${productId}`;

/** A month has no pack sizes: beside a month's old total, the season's pack quantities would read as part of it. */
const shownPacks = (planType: RequestPlanType, line: OfficialLine) => (planType === "BOTH" ? {} : line.packs);

/** One line's figures beside the addition; null when nothing is planned or waiting for that product. */
type LineView = (NonNullable<import("./types").PlanLineDetail["approved"]> & { rate?: number; nbvPercent?: number }) | null;

/** The current approved figures and reasons beside each requested addition, for the officer and the approver. */
export async function additionalRequestView(plan: Plan & { status: PlanStatus; approvedAt: Date | null; submittedAt: Date | null; season: { seasonalMode: string; status: string } }) {
  const meta = await loadMeta(prisma, plan.id);
  const decision = plan.status === "RETURNED" || plan.status === "REJECTED" ? await prisma.approvalAction.findFirst({
    where: { seasonPlanId: plan.id, action: { in: ["RETURN", "REJECT"] } }, orderBy: { createdAt: "desc" },
    select: { remarks: true, createdAt: true, actor: { select: { name: true } } },
  }) : null;
  const request = {
    dealerType: meta.dealerType, planType: meta.planType, monthName: meta.monthName, approvedAt: plan.approvedAt?.toISOString() ?? null,
    decision: decision && { remarks: decision.remarks, by: decision.actor.name, at: decision.createdAt.toISOString() },
  };
  if (plan.status === "APPROVED") {
    const from = (meta.approvedFrom ?? {}) as unknown as ApprovedFrom;
    const saved = Object.values(from);
    const lines = await prisma.planLine.findFirst({ where: { planDealer: { seasonPlanId: plan.id }, inputValue: { gt: 0 } }, select: { inputMode: true } });
    return {
      request: { ...request, issues: [] as RequestIssue[] }, extraPackIds: [...new Set(saved.flatMap(line => Object.keys(line.packs)))],
      // The unit it was approved in, whatever the season uses now.
      mode: (lines?.inputMode ?? (changesSeason(meta.planType) ? "PACK_SIZE" : "TOTAL_QUANTITY")) as PlanningMode,
      lineOf: (dealerId: string, productId: string): LineView => from[figureKey(dealerId, productId)] ?? null,
    };
  }
  if (plan.season.status !== "OPEN") {
    // Kept for its history only: nothing was approved, so there is no old total to show beside what was asked for.
    const line = await prisma.planLine.findFirst({ where: { planDealer: { seasonPlanId: plan.id }, inputValue: { gt: 0 } }, select: { inputMode: true } });
    return {
      request: { ...request, issues: [{ code: "season_closed", vars: {} }] as RequestIssue[] }, extraPackIds: [] as string[],
      mode: (line?.inputMode ?? (changesSeason(meta.planType) ? plan.season.seasonalMode : "TOTAL_QUANTITY")) as PlanningMode,
      lineOf: (): LineView => ({ current: null, packs: {} }),
    };
  }
  const { issues, target, official, dealers } = await evaluate(prisma, plan, meta, false);
  const dealerIds = dealers.map(dealer => dealer.dealerId);
  const [context, waiting] = target ? await Promise.all([seasonContext(prisma, target, dealerIds), waitingElsewhere(prisma, plan, meta, target, dealerIds)]) : [new Map() as SeasonContext, new Map<string, number>()];
  const packsOf = (line: OfficialLine) => shownPacks(meta.planType, line);
  const season = target ? null : await prisma.season.findUnique({ where: { id: plan.seasonId }, select: { seasonalMode: true, monthlyMode: true } });
  return {
    request: { ...request, issues }, mode: target?.mode ?? requestMode(meta.planType, season!.seasonalMode as PlanningMode, season!.monthlyMode as PlanningMode),
    extraPackIds: [...new Set([...official.values()].flatMap(lines => [...lines.values()].flatMap(line => Object.entries(packsOf(line)).filter(([, quantity]) => quantity > 0).map(([id]) => id))))],
    lineOf: (dealerId: string, productId: string): LineView => {
      const line = official.get(dealerId)?.get(productId);
      const key = figureKey(dealerId, productId);
      const pending = waiting.get(key), across = context.get(key);
      const month = target?.monthId && (line || across) ? { seasonTarget: across?.seasonTarget ?? 0, plannedAllMonths: across?.plannedAllMonths ?? 0, seasonSales: line?.seasonSales ?? 0, monthSales: line?.monthSales ?? 0 } : undefined;
      if (!line) return pending || month ? { current: 0, packs: {}, month, pending } : null;
      const priced = line.current !== 0 || line.seasonTarget > 0 || changesMonth(meta.planType);
      return { current: line.current, packs: packsOf(line), ...(priced ? { rate: line.stored.rate, nbvPercent: line.stored.nbvPercent } : {}),
        month, pending };
    },
  };
}

/* --------------------------------- Submission ------------------------------ */

/** Existing dealers that were only looked at are dropped; anything else unfinished or no longer allowed stops the submission with its reason. */
export async function prepareAdditionalSubmission(tx: Tx, plan: Plan) {
  const meta = await loadMeta(tx, plan.id);
  const evaluation = await evaluate(tx, plan, meta, true);
  if (evaluation.issues[0]) throw issueError(evaluation.issues[0]);
  const unused = evaluation.dealers.filter(dealer => !asked(dealer).length).map(dealer => dealer.id);
  if (unused.length) await tx.planDealer.deleteMany({ where: { id: { in: unused } } });
}

/* ---------------------------------- Approval ------------------------------- */

/**
 * If the dealer already made sales while awaiting approval, use the same stored coverage
 * precedence as Territory Plan. Insert missing monthly actuals without overwriting saved allocations
 * or previously published actuals. A later ordinary Sales Upload/Tally refresh remains authoritative.
 * `onlyLines` limits this to the lines a request just created (a product added to an existing dealer).
 */
async function seedRecordedSales(tx: Tx, seasonId: string, parentId: string, dealerIds: string[], onlyLines?: ReadonlySet<string>) {
  if (!dealerIds.length || onlyLines?.size === 0) return;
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
  if (missing.size && !onlyLines) await tx.planLine.createMany({ data: [...missing.values()], skipDuplicates: true });
  const lines = await tx.planLine.findMany({ where: { planDealer: { seasonPlanId: parentId, dealerId: { in: dealerIds } } },
    select: { id: true, productId: true, planDealer: { select: { dealerId: true } } } });
  const lineByProduct = new Map(lines.map(line => [JSON.stringify([line.planDealer.dealerId, line.productId]), line.id]));
  const entries = actuals.flatMap(actual => {
    const id = lineByProduct.get(JSON.stringify([actual.dealerId, actual.productId]));
    return id && (!onlyLines || onlyLines.has(id)) ? [{ planLineId: id, seasonMonthId: actual.monthId, saleQty: Math.round(Number(actual.quantity)), saleValue: actual.amount }] : [];
  });
  if (entries.length) await tx.monthlyEntry.createMany({ data: entries, skipDuplicates: true });
}

/** Add one dealer's requested quantities to an official Seasonal Plan, keeping line ids, monthly targets and recorded sales. */
async function addSeasonalTargets(tx: Tx, planId: string, source: { dealerId: string; lines: RequestLine[] }) {
  const requested = asked(source);
  const existing = await tx.planDealer.findUnique({ where: { seasonPlanId_dealerId: { seasonPlanId: planId, dealerId: source.dealerId } }, select: { id: true, noPlan: true } });
  const dealer = existing ?? await tx.planDealer.create({ data: { seasonPlanId: planId, dealerId: source.dealerId }, select: { id: true, noPlan: true } });
  if (existing) await tx.planDealer.update({ where: { id: dealer.id }, data: { fromMonthlyPlan: false, noPlan: false, noPlanReason: null } });
  if (existing?.noPlan) {
    // Quantities left under No Plan were not approved targets; clearing the mark must not bring them back.
    await tx.planLine.updateMany({ where: { planDealerId: dealer.id }, data: { inputMode: null, inputValue: null } });
    await tx.planLinePack.deleteMany({ where: { planLine: { planDealerId: dealer.id } } });
  }
  const before = new Map((await tx.planLine.findMany({ where: { planDealerId: dealer.id }, select: officialLineSelect })).map(line => [line.productId, line]));
  // A dealer new to the plan gets the same product list as any seasonal dealer; otherwise only the requested products are added.
  const missing = (existing ? requested : source.lines).filter(line => !before.has(line.productId));
  if (missing.length) await tx.planLine.createMany({ data: missing.map(line => ({ planDealerId: dealer.id, productId: line.productId, rateSnapshot: line.rateSnapshot, nbvPercentSnapshot: line.nbvPercentSnapshot })) });
  const lines = new Map((await tx.planLine.findMany({ where: { planDealerId: dealer.id }, select: { id: true, productId: true } })).map(line => [line.productId, line.id]));
  for (const line of requested) {
    const id = lines.get(line.productId)!;
    const row = before.get(line.productId);
    const change = seasonalChange(row ? officialLine(row, false, { monthId: null, mode: "TOTAL_QUANTITY" }).stored : null, addition(line));
    if (!change) throw labeledError(409, "sales_planning.additional.error.changed");
    await tx.planLine.update({ where: { id }, data: { isAdditional: false, isAutoAdded: false } });
    if (change.kind === "set") {
      const pack = change.mode === "PACK_SIZE";
      await tx.planLine.update({ where: { id }, data: { rateSnapshot: line.rateSnapshot, nbvPercentSnapshot: line.nbvPercentSnapshot, inputMode: pack ? null : change.mode, inputValue: pack ? null : change.value } });
      await tx.planLinePack.deleteMany({ where: { planLineId: id } });
      if (pack) await tx.planLinePack.createMany({ data: Object.entries(change.packs).map(([packSizeId, quantity]) => ({ planLineId: id, packSizeId, quantity })) });
    } else if (change.kind === "add-packs") {
      // Increments in the database, so an administrator's correction saved at the same moment is never overwritten.
      for (const [packSizeId, quantity] of Object.entries(change.packs)) await tx.planLinePack.upsert({
        where: { planLineId_packSizeId: { planLineId: id, packSizeId } }, create: { planLineId: id, packSizeId, quantity }, update: { quantity: { increment: quantity } },
      });
    } else if (change.kind === "add-value") await tx.planLine.update({ where: { id }, data: { inputValue: { increment: change.value } } });
    else await tx.planLine.update({ where: { id }, data: { inputMode: change.mode, inputValue: change.value } });
  }
  return { isNew: !existing, createdLines: missing.map(line => lines.get(line.productId)!) };
}

/** Make a dealer and its requested products available on the plan a month belongs to, without giving them a seasonal target. */
async function openMonthlyLines(tx: Tx, planId: string, source: { dealerId: string; lines: RequestLine[] }) {
  const existing = await tx.planDealer.findUnique({ where: { seasonPlanId_dealerId: { seasonPlanId: planId, dealerId: source.dealerId } }, select: { id: true, lines: { select: { productId: true } } } });
  const dealer = existing ?? await tx.planDealer.create({ data: { seasonPlanId: planId, dealerId: source.dealerId }, select: { id: true } });
  const present = new Set(existing?.lines.map(line => line.productId));
  const missing = (existing ? asked(source) : source.lines).filter(line => !present.has(line.productId));
  // Same rows Monthly Planning makes: Add Dealer seeds the catalogue at zero, Add Product adds an additional line.
  if (missing.length) await tx.planLine.createMany({ data: missing.map(line => ({ planDealerId: dealer.id, productId: line.productId, rateSnapshot: line.rateSnapshot, nbvPercentSnapshot: line.nbvPercentSnapshot, isAdditional: !!existing })) });
  const lines = new Map((await tx.planLine.findMany({ where: { planDealerId: dealer.id }, select: { id: true, productId: true } })).map(line => [line.productId, line.id]));
  return { isNew: !existing, lines, createdLines: missing.map(line => lines.get(line.productId)!) };
}

async function addMonthlyTargets(tx: Tx, monthId: string, mode: PlanningMode, source: { lines: RequestLine[] }, lines: Map<string, string>) {
  for (const line of asked(source)) {
    const value = storedValue(addition(line));
    const id = lines.get(line.productId)!;
    if (isQuantityMode(mode)) {
      await tx.monthlyEntry.upsert({ where: { planLineId_seasonMonthId: { planLineId: id, seasonMonthId: monthId } },
        create: { planLineId: id, seasonMonthId: monthId, planQty: value }, update: { planQty: { increment: value } } });
    } else {
      // planValue may be empty, and empty + n is empty in SQL, so the sum treats it as zero.
      await tx.$executeRaw(Prisma.sql`
        INSERT INTO "MonthlyEntry" ("id", "planLineId", "seasonMonthId", "inputMode", "planValue", "updatedAt")
        VALUES (${randomUUID()}, ${id}, ${monthId}, ${mode}, ${String(round4(value))}::numeric, NOW())
        ON CONFLICT ("planLineId", "seasonMonthId") DO UPDATE SET "inputMode" = EXCLUDED."inputMode",
          "planValue" = COALESCE("MonthlyEntry"."planValue", 0) + EXCLUDED."planValue", "updatedAt" = NOW()`);
    }
  }
}

/** The same conditions as at submission, for a reviewer who is not the last one. */
export async function assertAdditionalApprovable(tx: Tx, plan: Plan) {
  const { issues } = await evaluate(tx, plan, await loadMeta(tx, plan.id), true);
  if (issues[0]) throw issueError(issues[0]);
}

/**
 * Final approval: recheck, then add. The caller holds the officer/season lock and the request's row lock and has confirmed it is still pending, so
 * two requests for the same product are applied one after the other and a repeated approval never reaches this point.
 */
export async function applyAdditionalApproval(tx: Tx, plan: Plan & { version: number }, ctx: AuthContext) {
  const meta = await loadMeta(tx, plan.id);
  const resolved = await resolveTarget(tx, plan.seasonId, plan.officerId, meta);
  if ("issue" in resolved) throw issueError(resolved.issue);
  const { target } = resolved;
  // Every seasonal version this request writes to: the month may have been approved on an older one than the active version.
  const versions = [...new Set([...(changesSeason(meta.planType) ? [target.basePlanId] : []), ...(target.monthId ? [target.planId] : [])])];
  for (const id of [...versions].sort()) {
    const locked = await lockSeasonPlan(tx, id);
    if (!locked || locked.status !== "APPROVED" || locked.lifecycleState !== "ACTIVE") throw issueError({ code: "seasonal_required", vars: {} });
  }
  if (target.monthlyPlanId) {
    // Holding the month keeps it from closing between this check and the change.
    await tx.$queryRaw`SELECT "id" FROM "SeasonMonth" WHERE "id" = ${target.monthId} FOR SHARE`;
    const monthly = await lockMonthlyPlan(tx, target.monthlyPlanId);
    if (!monthly) throw issueError({ code: "month_closed", vars: { month: meta.monthName ?? "" } });
    if (monthly.status !== "APPROVED") throw issueError({ code: "month_not_approved", vars: { month: meta.monthName ?? "" } });
  }
  const { issues, dealers, official } = await evaluate(tx, plan, meta, true);
  if (issues[0]) throw issueError(issues[0]);

  const from: ApprovedFrom = {};
  for (const dealer of dealers) for (const line of dealer.lines) {
    const current = official.get(dealer.dealerId)?.get(line.productId);
    if ((!current || current.current === 0) && !storedValue(addition(line))) continue;
    const official_ = current && (current.current !== 0 || current.seasonTarget > 0 || target.monthId) ? current.stored : null;
    from[figureKey(dealer.dealerId, line.productId)] = { current: current ? current.current : 0, packs: current ? shownPacks(meta.planType, current) : {},
      rate: official_?.rate ?? num(line.rateSnapshot), nbvPercent: official_?.nbvPercent ?? num(line.nbvPercentSnapshot) };
  }

  const changed = new Map(versions.map(id => [id, { added: new Set<string>(), createdLines: new Set<string>() }]));
  const note = (planId: string, dealerId: string, change: { isNew: boolean; createdLines: string[] }) => {
    const plan = changed.get(planId)!;
    if (change.isNew || meta.dealerType === "NEW") plan.added.add(dealerId); else change.createdLines.forEach(id => plan.createdLines.add(id));
  };
  const months: (() => Promise<void>)[] = [];
  for (const dealer of dealers) {
    // The season first: a product new to the plan becomes one of its seasonal products, and the month then uses that same line.
    if (changesSeason(meta.planType)) note(target.basePlanId, dealer.dealerId, await addSeasonalTargets(tx, target.basePlanId, dealer));
    if (target.monthId) {
      const opened = await openMonthlyLines(tx, target.planId, dealer);
      note(target.planId, dealer.dealerId, opened);
      months.push(() => addMonthlyTargets(tx, target.monthId!, target.mode, dealer, opened.lines));
    }
  }
  // Recorded sales first: they create the month's entry, which the target is then added to.
  for (const [planId, { added, createdLines }] of changed) {
    await seedRecordedSales(tx, plan.seasonId, planId, [...added]);
    await seedRecordedSales(tx, plan.seasonId, planId, dealers.map(dealer => dealer.dealerId).filter(id => !added.has(id)), createdLines);
  }
  for (const apply of months) await apply();

  const now = new Date();
  if (target.monthlyPlanId) {
    await tx.monthlyPlanDealer.updateMany({ where: { monthlyPlanId: target.monthlyPlanId, dealerId: { in: dealers.map(dealer => dealer.dealerId) }, noPlan: true }, data: { noPlan: false, noPlanReason: null } });
    await tx.monthlyPlan.update({ where: { id: target.monthlyPlanId }, data: { lastSavedAt: now } });
  }
  if (changesSeason(meta.planType)) await tx.seasonPlan.update({ where: { id: target.basePlanId }, data: { lastSavedAt: now } });
  // A request from before the redesign has no row yet; it gets one so its approved figures are kept too.
  await tx.additionalRequest.upsert({ where: { seasonPlanId: plan.id }, update: { approvedFrom: from }, create: { seasonPlanId: plan.id, dealerType: meta.dealerType, planType: meta.planType, approvedFrom: from } });
  for (const history of [...(target.monthlyPlanId ? [{ monthlyPlanId: target.monthlyPlanId }] : []), ...(changesSeason(meta.planType) ? [{ seasonPlanId: target.basePlanId }] : [])]) await tx.approvalAction.create({ data: {
    ...history,
    actorId: ctx.userId, action: "APPROVE", fromStatus: "APPROVED", toStatus: "APPROVED",
    remarks: `Additional Plan request ${plan.version}: added targets for ${dealers.length} dealer(s).`,
  } });
}

/**
 * A new seasonal version becoming the official plan. A revision is a copy of the approved version, so it already holds every addition approved
 * before it was opened, as the officer has since edited it; only additions approved after that are still missing, and are added once. A plan that
 * is not a copy (an import, or a fresh plan) states its own figures and only regains new dealers it does not mention.
 */
export async function carryAdditionalTargets(tx: Tx, plan: Plan) {
  for (const dealer of await additionsToCarry(tx, plan)) await addSeasonalTargets(tx, plan.id, dealer);
}

/** The same additions, listed for whoever is still editing or reviewing that version: its own figures do not show them yet. */
export async function pendingCarriedAdditions(plan: Plan) {
  const carried = await additionsToCarry(prisma, plan);
  const aliases = await loadDealerAliasNameMap([...new Set(carried.map(dealer => dealer.dealerId))]);
  const out = new Map<string, { dealerName: string; productName: string; mode: PlanningMode; quantity: number }>();
  for (const dealer of carried) for (const line of asked(dealer)) {
    const stored = addition(line), mode = stored.inputMode ?? "PACK_SIZE";
    const key = `${figureKey(dealer.dealerId, line.productId)}|${mode}`;
    const sum = out.get(key) ?? { dealerName: aliases.get(dealer.dealerId) ?? dealer.dealer.name, productName: line.product.name, mode, quantity: 0 };
    out.set(key, { ...sum, quantity: round4(sum.quantity + storedValue(stored)) });
  }
  return [...out.values()].sort((a, b) => a.dealerName.localeCompare(b.dealerName) || a.productName.localeCompare(b.productName));
}

async function additionsToCarry(tx: Tx, plan: Plan): Promise<RequestDealer[]> {
  const version = await tx.seasonPlan.findUnique({ where: { id: plan.id }, select: { createdAt: true, supersedesId: true, dealers: { select: { dealerId: true, noPlan: true } } } });
  const requests = await tx.seasonPlan.findMany({
    where: { seasonId: plan.seasonId, officerId: plan.officerId, planningType: ADDITIONAL_TYPE, status: "APPROVED", approvedAt: { not: null } },
    include: { additionalRequest: { select: metaSelect }, dealers: { include: requestInclude } }, orderBy: { approvedAt: "asc" },
  });
  // Monthly additions stay with the month's own approved plan; what a request for both added to the season target is carried like a seasonal one.
  const seasonal = requests.filter(request => changesSeason(asMeta(request.additionalRequest).planType));
  const carried: RequestDealer[] = [];
  if (!version || !seasonal.length) return carried;
  const owners = await getCurrentOwnerByDealer(seasonal.flatMap(request => request.dealers.map(dealer => dealer.dealerId)), tx);
  const planned = new Set((await planDealers(tx, plan.id, plan.officerId)).filter(dealer => dealer.hasSeasonal).map(dealer => dealer.dealerId));
  const noPlan = new Set(version.dealers.filter(dealer => dealer.noPlan).map(dealer => dealer.dealerId));
  for (const request of seasonal) {
    const later = request.approvedAt! > version.createdAt;
    if (!later && version.supersedesId) continue;
    for (const dealer of request.dealers) {
      if (owners.get(dealer.dealerId) !== plan.officerId || noPlan.has(dealer.dealerId)) continue;
      if (!later && (planned.has(dealer.dealerId) || asMeta(request.additionalRequest).dealerType !== "NEW")) continue;
      if (asked(dealer).length) carried.push(dealer);
    }
  }
  return carried;
}
