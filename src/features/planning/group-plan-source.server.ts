import "server-only";
import { Prisma, Role } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { inOpenPlanningPeriod } from "@/lib/open-planning-period";
import { SEASON_MONTH_ORDER } from "@/lib/season-calendar";
import { getCurrentOwnerByDealer } from "@/lib/scope";
import { loadEffectiveProduct, type EffectiveProductResolver } from "@/features/products/merge.server";
import { loadDealerAliasNameMap } from "@/lib/dealer-display-name.server";
import type { ClearanceInfo } from "@/features/users/catalogue.server";

/**
 * Territory report reads, shared by every state/season part of ONE report request.
 *
 * A multi-state or financial-year report builds one part per state and season (up to 18 for All States in a
 * month). Each part used to run the same ~18 reads with only its own ids. Here, the parts run together and every
 * read made in the same turn of the event loop becomes ONE query over the union of their ids. Each part then
 * keeps only the rows its own query would have returned, by applying that query's conditions in memory, so a
 * part never sees another part's plans, dealers or sales. Per-dealer facts (current owner, display name) and
 * request-wide lists (all dealers, aliases, product merges, pack sizes) are read once.
 *
 * A source lives for one request only: nothing is shared between users or requests.
 */

/** Collects requests made in the same turn of the event loop and answers all of them with one read. */
function tickBatch<Req, Res>(run: (requests: Req[]) => Promise<Res>): (request: Req) => Promise<Res> {
  let queue: { requests: Req[]; promise: Promise<Res> } | null = null;
  return (request) => {
    if (!queue) {
      const requests: Req[] = [];
      const promise = new Promise<Res>((resolve, reject) => setImmediate(() => {
        queue = null;
        run(requests).then(resolve, reject);
      }));
      queue = { requests, promise };
    }
    queue.requests.push(request);
    return queue.promise;
  };
}

const once = <T,>(load: () => Promise<T>) => { let value: Promise<T> | undefined; return () => (value ??= load()); };

/**
 * A per-id fact that does not depend on who asks (for example a dealer's current owner), read once per id.
 * Ids already being read are waited for, not read again.
 */
function perIdCache<V>(fetch: (ids: string[]) => Promise<Map<string, V>>) {
  const known = new Map<string, V | undefined>(), pending = new Map<string, Promise<void>>();
  const batch = tickBatch(async (lists: string[][]) => {
    const ids = [...new Set(lists.flat())].filter(id => !known.has(id));
    const found = ids.length ? await fetch(ids) : new Map<string, V>();
    for (const id of ids) { known.set(id, found.get(id)); pending.delete(id); }
  });
  return async (ids: readonly string[]): Promise<Map<string, V>> => {
    const waits = new Set<Promise<void>>(), fresh: string[] = [];
    for (const id of ids) if (!known.has(id)) { const wait = pending.get(id); if (wait) waits.add(wait); else fresh.push(id); }
    if (fresh.length) { const wait = batch(fresh); for (const id of fresh) pending.set(id, wait); waits.add(wait); }
    if (waits.size) await Promise.all(waits);
    const out = new Map<string, V>();
    for (const id of ids) { const value = known.get(id); if (value !== undefined) out.set(id, value); }
    return out;
  };
}

const union = <T,>(lists: readonly (readonly T[])[]) => [...new Set(lists.flat())];

export type SeasonRead = {
  id: string; name: string; year: number; seasonalMode: string | null; monthlyMode: string | null;
  startMonth: number | null; startYear: number | null; endMonth: number | null; endYear: number | null;
  months: { id: string; name: string; order: number; calendarMonth?: number | null; calendarYear?: number | null }[];
};
type ProductRef = { name: string; technicalName: string | null; rate: unknown; nbvPercent: unknown };
export type PlanDealerRead = {
  seasonPlanId: string; noPlan: boolean; fromMonthlyPlan: boolean;
  dealer: { id: string; name: string; isActive: boolean; status: string };
  lines: {
    productId: string; inputMode: string | null; isAdditional: boolean; isAutoAdded: boolean; inputValue: unknown;
    rateSnapshot: unknown; nbvPercentSnapshot: unknown; product: ProductRef; packs: { quantity: number }[];
    monthlyEntries: { seasonMonthId: string; planQty: unknown; saleQty: unknown; planValue: unknown; saleValue: unknown }[];
  }[];
};
type ActualRead = { dealerId: string; productId: string; quantity: unknown; amount: unknown; dealer: { id: string; name: string }; product: ProductRef };
export type SnapshotRead = { id: string; monthKey: string; actualDealerIds: string[]; summary: unknown; jobId: string | null; observedAt: Date; actuals: ActualRead[] };
export type UploadRead = { monthKey: string; complete: boolean; coveredDealerIds: string[]; actuals: ActualRead[] };
/** Actuals read for several parts, grouped by dealer in read order, so each part takes only its own dealers. */
type ByDealer = Map<string, ActualRead[]>;
/**
 * The actuals a part may need, known as soon as its plans are: its months, for dealers in its plans or currently
 * assigned to its officers. The read starts then; the part later keeps only the dealers it actually plans.
 */
export type ActualRequest = { monthKeys: string[]; planIds: string[]; officerIds: string[]; productScope?: string[] };
/** A flat actual row as read: decimals arrive as exact text, converted by the builder's `num()` like Prisma decimals. */
type ActualRow = { parentId: string; dealerId: string; productId: string; quantity: number | string; amount: string; dealerName: string };

/** One union read per distinct product scope (a request has one; keeping them apart keeps the reads exact). */
const byProductScope = <R extends { productScope?: string[] }>(requests: R[]) => {
  const groups = new Map<string, R[]>();
  for (const request of requests) { const key = JSON.stringify(request.productScope ?? null); groups.set(key, [...(groups.get(key) ?? []), request]); }
  return [...groups.values()];
};
const sameProductScope = (a?: string[], b?: string[]) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** `= ANY(array)` keeps the whole id list in ONE bind parameter, so no list can exceed the parameter limit. */
const anyOf = (ids: readonly string[]) => Prisma.sql`ANY(${[...ids]}::text[])`;
const productFilter = (column: Prisma.Sql, products?: string[]) => products ? Prisma.sql`AND ${column} = ${anyOf(products)}` : Prisma.empty;

export function createGroupPlanSource() {
  const currentOwners = perIdCache(ids => getCurrentOwnerByDealer(ids));
  const aliasNames = perIdCache(ids => loadDealerAliasNameMap(ids));
  /** Per-dealer facts every part asks for once it has these dealers: read as soon as the dealers are known. */
  const dealersKnown = (dealerIds: string[]) => { void currentOwners(dealerIds).catch(() => undefined); void aliasNames(dealerIds).catch(() => undefined); };
  const effectiveProduct = once((): Promise<EffectiveProductResolver> => loadEffectiveProduct());
  const allDealers = once(() => prisma.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }));
  const allAliases = once(() => prisma.dealerAlias.findMany({ select: { tallyName: true, systemDealerId: true } }));
  const groups = tickBatch(async (ids: string[]) => new Map((await prisma.userGroup.findMany({
    where: { id: { in: union([ids]) } }, select: { id: true, name: true },
  })).map(group => [group.id, group])));

  const seasons = tickBatch(async (ids: string[]) => new Map(((await prisma.season.findMany({
    where: inOpenPlanningPeriod("season", { id: { in: union([ids]) } }),
    select: { id: true, startMonth: true, startYear: true, endMonth: true, endYear: true, name: true, year: true, seasonalMode: true, monthlyMode: true, months: { where: { status: "OPEN" }, orderBy: SEASON_MONTH_ORDER, select: { id: true, name: true, order: true, calendarMonth: true, calendarYear: true } } },
  })) as SeasonRead[]).map(season => [season.id, season])));

  const packSizes = once(() => prisma.packSize.findMany({ where: { isActive: true, isPlanning: true }, orderBy: { displayOrder: "asc" }, select: { id: true, name: true } }) as Promise<{ id: string; name: string }[]>);

  // Officers: one read per distinct officer filter (a request has one), ordered by name as before.
  const officers = tickBatch(async (requests: { groupId: string; officerId?: string }[]) => {
    const out = new Map<string, { id: string; name: string; groupId: string | null }[]>();
    for (const officerId of new Set(requests.map(r => r.officerId ?? ""))) {
      const groupIds = union([requests.filter(r => (r.officerId ?? "") === officerId).map(r => r.groupId)]);
      out.set(officerId, await prisma.user.findMany({
        where: { groupId: { in: groupIds }, role: { in: [Role.SALES_OFFICER, Role.REGIONAL_MANAGER] }, isActive: true, ...(officerId ? { id: officerId } : {}) },
        orderBy: { name: "asc" },
        select: { id: true, name: true, groupId: true },
      }));
    }
    return out;
  });

  const seasonPlans = tickBatch((requests: { seasonId: string; officerIds: string[] }[]) => prisma.seasonPlan.findMany({
    where: inOpenPlanningPeriod("seasonPlan", { seasonId: { in: union([requests.map(r => r.seasonId)]) }, officerId: { in: union(requests.map(r => r.officerIds)) }, planningType: "SEASONAL", lifecycleState: "ACTIVE" }),
    select: { id: true, seasonId: true, officerId: true, version: true, status: true, isActiveVersion: true },
    orderBy: [{ version: "desc" }, { id: "asc" }],
  }) as Promise<{ id: string; seasonId: string; officerId: string; version: number; status: string; isActiveVersion: boolean }[]>);

  const monthlyPlans = tickBatch((planIdLists: string[][]) => prisma.monthlyPlan.findMany({
    where: inOpenPlanningPeriod("monthlyPlan", { seasonPlanId: { in: union(planIdLists) } }),
    select: { seasonPlanId: true, seasonMonthId: true, status: true },
  }) as Promise<{ seasonPlanId: string; seasonMonthId: string; status: string }[]>);

  // Every product, read once: plan lines and actuals point at these shared, read-only objects.
  const products = once(async () => new Map(((await prisma.product.findMany({
    select: { id: true, name: true, technicalName: true, rate: true, nbvPercent: true },
  })) as (ProductRef & { id: string })[]).map(({ id, ...product }) => [id, product])));

  // Plan dealers with their lines, packs and monthly entries: four flat reads joined through the plan ids,
  // assembled in memory (the nested form spent most of its time building per-row objects). Like the nested
  // reads they replace, packs and entries come in the database's own order; only their sums are used.
  const planDealers = tickBatch(async (requests: { planIds: string[]; monthIds: string[]; productScope?: string[] }[]) => {
    const rows: (PlanDealerRead & { productScope?: string[] })[] = [];
    for (const group of byProductScope(requests)) {
      const planIds = union(group.map(r => r.planIds)), scope = group[0].productScope;
      if (!planIds.length) continue;
      const inPlans = Prisma.sql`FROM "PlanLine" l JOIN "PlanDealer" pd ON pd."id" = l."planDealerId" JOIN "Dealer" d ON d."id" = pd."dealerId" AND d."deletedAt" IS NULL
        WHERE pd."seasonPlanId" = ${anyOf(planIds)}`;
      const [productById, dealers, lines, packs, entries] = await Promise.all([
        products(),
        prisma.planDealer.findMany({
          where: { seasonPlanId: { in: planIds }, dealer: { deletedAt: null } },
          select: { id: true, seasonPlanId: true, noPlan: true, fromMonthlyPlan: true, dealer: { select: { id: true, name: true, isActive: true, status: true } } },
          orderBy: { id: "asc" },
        }),
        prisma.$queryRaw<{ id: string; planDealerId: string; productId: string; inputMode: string | null; isAdditional: boolean; isAutoAdded: boolean; inputValue: string | null; rateSnapshot: string | null; nbvPercentSnapshot: string | null }[]>`
          SELECT l."id", l."planDealerId", l."productId", l."inputMode", l."isAdditional", l."isAutoAdded",
            l."inputValue"::text AS "inputValue", l."rateSnapshot"::text AS "rateSnapshot", l."nbvPercentSnapshot"::text AS "nbvPercentSnapshot"
          ${inPlans} ORDER BY l."id"`,
        prisma.$queryRaw<{ planLineId: string; quantity: number }[]>`
          SELECT p."planLineId", p."quantity" FROM "PlanLinePack" p JOIN (SELECT l."id", l."productId" ${inPlans}) l ON l."id" = p."planLineId"
          WHERE TRUE ${productFilter(Prisma.sql`l."productId"`, scope)}`,
        prisma.$queryRaw<{ planLineId: string; seasonMonthId: string; planQty: number; saleQty: number; planValue: string | null; saleValue: string | null }[]>`
          SELECT e."planLineId", e."seasonMonthId", e."planQty", e."saleQty", e."planValue"::text AS "planValue", e."saleValue"::text AS "saleValue"
          FROM "MonthlyEntry" e JOIN (SELECT l."id", l."productId" ${inPlans}) l ON l."id" = e."planLineId"
          WHERE e."seasonMonthId" = ${anyOf(union(group.map(r => r.monthIds)))} ${productFilter(Prisma.sql`l."productId"`, scope)}`,
      ]);
      const packsByLine = new Map<string, { quantity: number }[]>();
      for (const { planLineId, quantity } of packs) packsByLine.set(planLineId, [...(packsByLine.get(planLineId) ?? []), { quantity }]);
      const entriesByLine = new Map<string, PlanDealerRead["lines"][number]["monthlyEntries"]>();
      for (const { planLineId, ...entry } of entries) {
        const list = entriesByLine.get(planLineId);
        if (list) list.push(entry); else entriesByLine.set(planLineId, [entry]);
      }
      const linesByDealer = new Map<string, PlanDealerRead["lines"]>();
      for (const { id, planDealerId, ...line } of lines) {
        const product = productById.get(line.productId)!;
        const list = linesByDealer.get(planDealerId) ?? [];
        list.push({ ...line, product, packs: packsByLine.get(id) ?? [], monthlyEntries: entriesByLine.get(id) ?? [] });
        linesByDealer.set(planDealerId, list);
      }
      for (const { id, ...dealer } of dealers) rows.push({ ...dealer, lines: linesByDealer.get(id) ?? [], productScope: scope });
    }
    dealersKnown(rows.map(row => row.dealer.id));
    return rows;
  });

  // Dealers with an open assignment to each officer: the dealers a part reads actuals for beyond its planned ones.
  const assignedDealers = perIdCache(async (officerIds) => {
    const byOfficer = new Map<string, string[]>(officerIds.map(id => [id, []]));
    for (const { dealerId, officerId } of await prisma.dealerAssignment.findMany({
      where: { officerId: { in: officerIds }, effectiveTo: null, dealer: { deletedAt: null } },
      select: { dealerId: true, officerId: true },
    })) byOfficer.get(officerId)!.push(dealerId);
    return byOfficer;
  });
  /** Rows of dealers planned in any requested plan, or open-assigned to a requested officer: every part's own rows. */
  const actualDealerCondition = (requests: ActualRequest[]) => Prisma.sql`(
    a."dealerId" IN (SELECT pd."dealerId" FROM "PlanDealer" pd WHERE pd."seasonPlanId" = ${anyOf(union(requests.map(r => r.planIds)))})
    OR EXISTS (SELECT 1 FROM "DealerAssignment" da WHERE da."dealerId" = a."dealerId" AND da."effectiveTo" IS NULL
      AND da."officerId" = ${anyOf(union(requests.map(r => r.officerIds)))}))`;
  /** Rows grouped by capture/month, then by dealer, keeping the read order. */
  const actualRows = async (rows: ActualRow[]) => {
    dealersKnown(rows.map(row => row.dealerId));
    const productById = await products(), dealerById = new Map<string, { id: string; name: string }>(), byParent = new Map<string, ByDealer>();
    for (const { parentId, dealerId, productId, quantity, amount, dealerName } of rows) {
      let dealer = dealerById.get(dealerId);
      if (!dealer) { dealer = { id: dealerId, name: dealerName }; dealerById.set(dealerId, dealer); }
      let byDealer = byParent.get(parentId);
      if (!byDealer) { byDealer = new Map(); byParent.set(parentId, byDealer); }
      const actual = { dealerId, productId, quantity, amount, dealer, product: productById.get(productId)! };
      const list = byDealer.get(dealerId);
      if (list) list.push(actual); else byDealer.set(dealerId, [actual]);
    }
    return byParent;
  };
  /** A part's own actuals, as its own read returned them: dealers it plans, or open-assigned to its officers. */
  const ownActuals = async (scope: ActualRequest, dealerIds: readonly string[]) => {
    const mine = new Set(dealerIds);
    for (const assigned of (await assignedDealers(scope.officerIds)).values()) for (const dealerId of assigned) mine.add(dealerId);
    return (byDealer: ByDealer) => {
      const out: ActualRead[] = [];
      for (const [dealerId, list] of byDealer) if (mine.has(dealerId)) for (const actual of list) out.push(actual);
      return out;
    };
  };

  const snapshots = tickBatch(async (requests: ActualRequest[]) => {
    const rows: (Omit<SnapshotRead, "actuals"> & { byDealer: ByDealer; productScope?: string[] })[] = [];
    for (const group of byProductScope(requests)) {
      const found = await prisma.tallySalesSnapshot.findMany({
        where: { monthKey: { in: union(group.map(r => r.monthKeys)) }, actualDealerIds: { isEmpty: false } },
        orderBy: [{ observedAt: "desc" }, { id: "desc" }],
        distinct: ["monthKey"],
        select: { id: true, monthKey: true, actualDealerIds: true, summary: true, jobId: true, observedAt: true },
      });
      const actuals = found.length ? await actualRows(await prisma.$queryRaw<ActualRow[]>`
        SELECT a."snapshotId" AS "parentId", a."dealerId", a."productId", a."quantity"::text AS "quantity", a."amount"::text AS "amount", d."name" AS "dealerName"
        FROM "TallySalesActual" a JOIN "Dealer" d ON d."id" = a."dealerId" AND d."deletedAt" IS NULL
        WHERE a."snapshotId" = ${anyOf(found.map(f => f.id))} AND ${actualDealerCondition(group)}
          ${productFilter(Prisma.sql`a."productId"`, group[0].productScope)}
        ORDER BY a."snapshotId", a."dealerId", a."productId"`) : new Map<string, ByDealer>();
      for (const snapshot of found as Omit<SnapshotRead, "actuals">[])
        rows.push({ ...snapshot, byDealer: actuals.get(snapshot.id) ?? new Map(), productScope: group[0].productScope });
    }
    return rows;
  });

  const uploads = tickBatch(async (requests: ActualRequest[]) => {
    const rows: (Omit<UploadRead, "actuals"> & { byDealer: ByDealer; productScope?: string[] })[] = [];
    for (const group of byProductScope(requests)) {
      const found = await prisma.salesUploadMonth.findMany({
        where: { monthKey: { in: union(group.map(r => r.monthKeys)) } },
        select: { id: true, monthKey: true, complete: true, coveredDealerIds: true },
      });
      const actuals = found.length ? await actualRows(await prisma.$queryRaw<ActualRow[]>`
        SELECT a."monthId" AS "parentId", a."dealerId", a."productId", a."quantity", a."amount"::text AS "amount", d."name" AS "dealerName"
        FROM "SalesUploadActual" a JOIN "Dealer" d ON d."id" = a."dealerId" AND d."deletedAt" IS NULL
        WHERE a."monthId" = ${anyOf(found.map(f => f.id))} AND ${actualDealerCondition(group)}
          ${productFilter(Prisma.sql`a."productId"`, group[0].productScope)}
        ORDER BY a."monthId", a."dealerId", a."productId"`) : new Map<string, ByDealer>();
      for (const { id, ...upload } of found) rows.push({ ...upload, byDealer: actuals.get(id) ?? new Map(), productScope: group[0].productScope });
    }
    return rows;
  });

  const clearance = perIdCache(async (groupIds) => {
    const byGroup = new Map<string, [string, ClearanceInfo][]>(groupIds.map(id => [id, []]));
    for (const row of (await prisma.groupProductCatalogue.findMany({
      where: { groupId: { in: groupIds }, isClearance: true },
      select: { groupId: true, productId: true, clearanceQty: true },
    })) as { groupId: string; productId: string; clearanceQty: number | null }[]) byGroup.get(row.groupId)!.push([row.productId, { clearanceQty: row.clearanceQty }]);
    return byGroup;
  });

  const memo = <T,>(load: (snapshotIds: string[]) => Promise<T>) => {
    const values = new Map<string, Promise<T>>();
    return (snapshotIds: string[]) => {
      const key = [...snapshotIds].sort().join(",");
      let value = values.get(key);
      if (!value) { value = load(snapshotIds); values.set(key, value); }
      return value;
    };
  };
  const voucherParties = memo(ids => prisma.tallySalesVoucher.groupBy({
    by: ["snapshotId", "partyName"],
    where: { snapshotId: { in: ids }, cancelled: false, optional: false },
  }));
  const creditNotes = memo(ids => prisma.tallySalesVoucher.findMany({
    where: { snapshotId: { in: ids }, family: "Credit Note" },
    select: { id: true, guid: true, snapshotId: true, partyName: true, billDate: true, billNumber: true, typeName: true, ledgerEntries: true, cancelled: true, optional: true, _count: { select: { items: true } } },
    orderBy: [{ billDate: "desc" }, { billNumber: "asc" }, { id: "asc" }],
  }));
  const snapshotVersions = memo(ids => prisma.tallySalesSnapshot.findMany({ where: { id: { in: ids } }, select: { id: true, jobId: true } }));

  return {
    groupName: async (groupId: string) => {
      // Every part needs these later: start them with the first reads.
      void Promise.resolve().then(() => Promise.all([products(), effectiveProduct()])).catch(() => undefined);
      void clearance([groupId]).catch(() => undefined);
      return (await groups(groupId)).get(groupId) ?? null;
    },
    /** A fresh copy per part: a part replaces `months` with its own calendar months. */
    season: async (seasonId: string): Promise<SeasonRead | null> => {
      const season = (await seasons(seasonId)).get(seasonId);
      return season ? { ...season, months: season.months.map(month => ({ ...month })) } : null;
    },
    packSizes: async () => (await packSizes()).map(size => ({ ...size })),
    officers: async (groupId: string, officerId?: string) =>
      ((await officers({ groupId, officerId })).get(officerId ?? "") ?? []).filter(o => o.groupId === groupId).map(({ id, name }) => ({ id, name })),
    seasonPlans: async (seasonId: string, officerIds: string[]) => {
      const mine = new Set(officerIds);
      return (await seasonPlans({ seasonId, officerIds })).filter(plan => plan.seasonId === seasonId && mine.has(plan.officerId))
        .map(({ seasonId: _season, ...plan }) => plan);
    },
    effectiveProduct,
    productIds: async () => [...(await products()).keys()],
    monthlyPlans: async (planIds: string[]) => {
      const mine = new Set(planIds);
      return (await monthlyPlans(planIds)).filter(plan => mine.has(plan.seasonPlanId));
    },
    /** The part's plan dealers, each line carrying only the part's own months. */
    planDealers: async (planIds: string[], monthIds: string[], productScope?: string[]): Promise<PlanDealerRead[]> => {
      // Plan order (newest version first, as the plans were read), then row id: a dealer's first drawer record,
      // which shows its sales, then always comes from its newest plan version.
      const months = new Set(monthIds), planOrder = new Map(planIds.map((id, index) => [id, index]));
      return (await planDealers({ planIds, monthIds, productScope }))
        .filter(row => planOrder.has(row.seasonPlanId) && sameProductScope(row.productScope, productScope))
        .sort((a, b) => planOrder.get(a.seasonPlanId)! - planOrder.get(b.seasonPlanId)!)
        .map(({ productScope: _scope, ...row }) => ({ ...row, lines: row.lines.map(line =>
          line.monthlyEntries.every(entry => months.has(entry.seasonMonthId)) ? line // read-only: shared as is
            : { ...line, monthlyEntries: line.monthlyEntries.filter(entry => months.has(entry.seasonMonthId)) }) }));
    },
    currentOwners,
    /**
     * Starts the part's Tally and upload actual reads (combined with every other part's) and returns functions that
     * give the part exactly the rows its own read would have: its months, and only `dealerIds` (the dealers it
     * plans) or dealers currently assigned to its officers.
     */
    actuals: (scope: ActualRequest, tally: boolean) => {
      const own = ownActuals.bind(null, scope), months = new Set(scope.monthKeys);
      void assignedDealers(scope.officerIds).catch(() => undefined); // needed with the rows below
      const found = { snapshots: tally ? snapshots(scope) : Promise.resolve([]), uploads: uploads(scope) };
      // A whole-report Tally build then reads dealer credit notes against every dealer's name and owner.
      if (tally && !scope.productScope) void allDealers().then(dealers => currentOwners(dealers.map(dealer => dealer.id))).catch(() => undefined);
      if (tally && !scope.productScope) void allAliases().catch(() => undefined);
      void found.snapshots.catch(() => undefined); void found.uploads.catch(() => undefined); // awaited below
      const mineOnly = <R extends { monthKey: string; productScope?: string[] }>(rows: R[]) =>
        rows.filter(row => months.has(row.monthKey) && sameProductScope(row.productScope, scope.productScope));
      return {
        snapshots: async (dealerIds: readonly string[]): Promise<SnapshotRead[]> => {
          const keep = await own(dealerIds);
          return mineOnly(await found.snapshots).map(({ productScope: _scope, byDealer, ...row }) => ({ ...row, actuals: keep(byDealer) }));
        },
        uploads: async (dealerIds: readonly string[]): Promise<UploadRead[]> => {
          const keep = await own(dealerIds);
          return mineOnly(await found.uploads).map(({ productScope: _scope, byDealer, ...row }) => ({ ...row, actuals: keep(byDealer) }));
        },
      };
    },
    allDealers,
    allAliases,
    voucherParties,
    /** A copy per part: each part sorts the notes by its own snapshot order. */
    creditNotes: async (snapshotIds: string[]) => [...await creditNotes(snapshotIds)],
    snapshotVersions,
    clearance: async (groupId: string) => new Map<string, ClearanceInfo>((await clearance([groupId])).get(groupId) ?? []),
    aliasNames,
  };
}

export type GroupPlanSource = ReturnType<typeof createGroupPlanSource>;
