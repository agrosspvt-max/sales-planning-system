import "server-only";
import { daybookSyncEnabled, missingSalesLedgerAsZeroEnabled, salesCompanyActualsEnabled, salesSyncEnabled } from "./rollout";
import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import { Prisma } from "@prisma/client";
import { z } from "zod";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { buildProductResolver } from "@/lib/product-resolver";
import { salesProductMatch } from "./sales-product-review";
import { isExcludedSalesProduct, salesReportingSummary } from "@/lib/sales-reporting-products";
import { salesUnit } from "./sales-units";
import { terminalSurvivor } from "@/lib/product-merge";
import { indiaDay } from "./billwise";
import { assertEnabled, assertTallyPermission, authenticateConnector, lockConnector } from "./service.server";
import { hashSales, salesPeriod, validateSales, type SalesResult } from "./sales";

import { salesPartyNames } from "./sales-party-names";
import { salesMonths } from "./sales-range";
import { lockSalesMonth } from "./sales-month-lock.server";
import { firstTallyMonth, monthText, tallyYear } from "./company-year";

type Tx = Prisma.TransactionClient;
const D = Prisma.Decimal;
const token = () => randomBytes(32).toString("base64url");
const LIMIT = 8 * 1024 * 1024;
export function assertSalesEnabled() {
  assertEnabled();
  if (!salesSyncEnabled()) throw new ApiError(503, "Tally sales synchronization is not enabled");
}
async function scope(db: Tx, monthKey: string) {
  const months = await db.seasonMonth.findMany({
    where: { calendarYear: +monthKey.slice(0, 4), calendarMonth: +monthKey.slice(5, 7) },
    select: { id: true, seasonId: true },
  });
  const plans = await db.seasonPlan.findMany({
    where: {
      seasonId: { in: months.map((m) => m.seasonId) },
      status: "APPROVED",
      isActiveVersion: true,
      lifecycleState: "ACTIVE",
      planningType: "SEASONAL",
    },
    select: {
      id: true,
      seasonId: true,
      dealers: {
        where: { dealer: { isActive: true, status: "ACTIVE" } },
        select: {
          id: true,
          dealerId: true,
          dealer: { select: { name: true } },
          lines: { select: { id: true, productId: true } },
        },
      },
    },
  });
  const [aliases, products] = await Promise.all([
    db.dealerAlias.findMany({
      select: { tallyName: true, systemDealerId: true },
      orderBy: { tallyName: "asc" },
    }),
    db.product.findMany({
      where: { OR: [{ isActive: true }, { mergedIntoId: { not: null } }] },
      select: {
        id: true,
        name: true,
        canonicalName: true,
        mergedIntoId: true,
        isActive: true,
        rate: true,
        nbvPercent: true,
      },
      orderBy: { id: "asc" },
    }),
  ]);
  const dealers = plans
    .flatMap((p) =>
      p.dealers.map((d) => ({
        planDealerId: d.id,
        dealerId: d.dealerId,
        name: d.dealer.name,
        monthId: months.find((m) => m.seasonId === p.seasonId)!.id,
        lines: d.lines
          .map((l) => ({ id: l.id, productId: l.productId }))
          .sort((a, b) => a.id.localeCompare(b.id)),
      })),
    )
    .sort((a, b) => a.planDealerId.localeCompare(b.planDealerId));
  const includeCompanyActuals = salesCompanyActualsEnabled();
  const salesDealers = includeCompanyActuals
    ? await db.dealer.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true },
        orderBy: { id: "asc" },
      })
    : [...new Map(dealers.map((d) => [d.dealerId, { id: d.dealerId, name: d.name }])).values()];
  const names = salesPartyNames(salesDealers, aliases, includeCompanyActuals);
  if (names.length > 2000 || dealers.length > 2000)
    throw new ApiError(422, "Sales scope is too large");
  const missingLedgerAsZero = missingSalesLedgerAsZeroEnabled();
  const fingerprint = hashSales(
    JSON.stringify({
      dealers,
      salesDealers,
      names,
      includeCompanyActuals,
      missingLedgerAsZero,
      products: products.map((p) => ({
        ...p,
        rate: String(p.rate),
        nbvPercent: String(p.nbvPercent),
      })),
    }),
  );
  return {
    dealers,
    salesDealers,
    names,
    products,
    fingerprint,
    missingLedgerAsZero,
    includeCompanyActuals,
  };
}
type Scope = Awaited<ReturnType<typeof scope>>;
function productMap(s: Scope) {
  const resolver = buildProductResolver(s.products);
  return (name: string) => salesProductMatch(resolver, name);
}

export function projectSales(result: SalesResult, s: Scope) {
  const ledgerNames = new Set(result.ledgers.map((l) => l.name));
  const dealerNames = new Map(s.salesDealers.map((d) => [d.id, d.name]));
  const byName = new Map(s.names.map((n) => [n.name, n.dealerIds]));
  const held = new Map<
    string,
    { dealerId: string; name: string; reason: string; details: string[] }
  >();
  function hold(id: string, reason: string, detail: string) {
    if (!dealerNames.has(id)) return;
    const h = held.get(id) ?? {
      dealerId: id,
      name: dealerNames.get(id)!,
      reason,
      details: [],
    };
    if (h.details.length < 50 && !h.details.includes(detail)) h.details.push(detail);
    held.set(id, h);
  }
  const missing = new Map<string, string[]>(),
    matched = new Set<string>();
  for (const n of s.names)
    for (const id of n.dealerIds) {
      if (s.missingLedgerAsZero && !ledgerNames.has(n.name)) {
        const details = missing.get(id) ?? [];
        details.push(n.name);
        missing.set(id, details);
      } else if (n.dealerIds.length !== 1) hold(id, "ALIAS_AMBIGUOUS", n.name);
      else if (!ledgerNames.has(n.name)) hold(id, "LEDGER_NOT_VERIFIED", n.name);
      else matched.add(id);
    }
  const unmatchedProducts = new Map<string, Set<string>>();
  let unmatchedProductLines = 0;
  const resolve = productMap(s),
    totals = new Map<
      string,
      Map<string, { qty: Prisma.Decimal; amount: Prisma.Decimal; units: Map<string, Prisma.Decimal> }>
    >();
  const pending = new Map<string, { dealerId: string; productId: string; name: string; notice: string; qty: Prisma.Decimal; amount: Prisma.Decimal; units: Map<string, Prisma.Decimal> }>();
  let unallocated = 0,
    unmappedVouchers = 0;
  for (const v of result.vouchers) {
    if (v.cancelled || v.optional) continue;
    if (!v.items.length && v.family === "Credit Note") unallocated++;
    const ids = byName.get(v.partyName);
    if (!ids || ids.length !== 1 || (s.missingLedgerAsZero && !ledgerNames.has(v.partyName))) {
      unmappedVouchers++;
      continue;
    }
    const id = ids[0];
    if (!dealerNames.has(id)) continue;
    const rows = totals.get(id) ?? new Map();
    totals.set(id, rows);
    for (const line of v.items) {
      if (isExcludedSalesProduct(line.stockItemName)) continue;
      const match = resolve(line.stockItemName);
      if (isExcludedSalesProduct(match.name) || match.product && isExcludedSalesProduct(match.product.name)) continue;
      const productId = match.productId;
      if (!match.product) {
        const stockItems = unmatchedProducts.get(id) ?? new Set<string>();
        if (stockItems.size < 50) stockItems.add(line.stockItemName);
        unmatchedProducts.set(id, stockItems);
        unmatchedProductLines++;
        const key = `${id}:${productId}`;
        const review = pending.get(key) ?? { dealerId: id, productId, name: match.name, notice: match.notice!, qty: new D(0), amount: new D(0), units: new Map<string, Prisma.Decimal>() };
        review.qty = review.qty.add(line.quantity);
        review.amount = review.amount.add(line.amount);
        if (+line.quantity !== 0) {
          const unit = salesUnit(line.unit);
          review.units.set(unit, (review.units.get(unit) ?? new D(0)).add(line.quantity));
        }
        pending.set(key, review);
        if (review.qty.abs().gte("1000000000000") || review.amount.abs().gte("10000000000"))
          hold(id, "PRODUCT_TOTAL_TOO_LARGE", line.stockItemName);
        continue;
      }
      const row = rows.get(productId) ?? {
        qty: new D(0),
        amount: new D(0),
        units: new Map<string, Prisma.Decimal>(),
      };
      row.qty = row.qty.add(line.quantity);
      row.amount = row.amount.add(line.amount);
      if (+line.quantity !== 0) {
        const unit = salesUnit(line.unit);
        row.units.set(unit, (row.units.get(unit) ?? new D(0)).add(line.quantity));
      }
      rows.set(productId, row);
      if (row.qty.abs().gte("1000000000000") || row.amount.abs().gte("10000000000"))
        hold(id, "PRODUCT_TOTAL_TOO_LARGE", line.stockItemName);
    }
  }
  const zeroed = [...missing]
    .filter(([id]) => dealerNames.has(id) && !matched.has(id) && !held.has(id))
    .map(([dealerId, details]) => ({
      dealerId,
      name: dealerNames.get(dealerId)!,
      reason: "LEDGER_NOT_FOUND_ZEROED",
      details,
    }));
  const serializeUnits = (units: Map<string, Prisma.Decimal>) => [...units].map(([unit, quantity]) => ({ unit, quantity: quantity.toString() }));
  const productUnits = [...totals].flatMap(([dealerId, rows]) => [...rows].map(([productId, row]) => {
    // A single numeric planning field cannot represent kg + litre. Money still publishes;
    // reports use the per-unit quantities and never present this placeholder as a total.
    if (row.units.size > 1) row.qty = new D(0);
    return { dealerId, productId, units: serializeUnits(row.units) };
  }));
  return {
    productReviewVersion: 1 as const,
    pendingProducts: [...pending.values()].filter(row => !held.has(row.dealerId)).map(({ qty, units, amount, ...row }) => ({
      ...row, quantity: units.size > 1 ? "0" : qty.toString(), amount: amount.toFixed(2), units: serializeUnits(units),
    })),
    productUnits: productUnits.filter(row => !held.has(row.dealerId)),
    held: [...held.values()],
    zeroed,
    totals,
    unallocated,
    unmappedVouchers,
    unmatchedProductLines,
    unmatchedProducts: [...unmatchedProducts].map(([dealerId, stockItems]) => ({
      dealerId,
      name: dealerNames.get(dealerId)!,
      stockItems: [...stockItems],
    })),
  };
}
async function publish(
  db: Tx,
  c: { id: string; companyName: string; anchorGuid: string },
  job: {
    id: string;
    monthKey: string;
    fromDate: string;
    throughDate: string;
    createdAt: Date;
    manual: boolean;
    scopeHash: string | null;
  },
  result: SalesResult,
  s: Scope,
) {
  if (s.fingerprint !== job.scopeHash)
    throw new ApiError(409, "Sales mappings or plans changed; request a new refresh");
  if (!job.manual && (job.monthKey !== indiaDay().slice(0, 7) || job.throughDate !== indiaDay()))
    throw new ApiError(409, "Sales date changed; request a new refresh");
  const began = Date.now();
  const progress = (stage: string, rows: number) =>
    console.info(
      "tally_sales_publish",
      JSON.stringify({
        jobId: job.id,
        month: job.monthKey,
        stage,
        rows,
        elapsedMs: Date.now() - began,
      }),
    );
  const projection = projectSales(result, s),
    heldIds = new Set(projection.held.map((h) => h.dealerId));
  const writes: {
    planLineId: string;
    monthId: string;
    qty: Prisma.Decimal;
    amount: Prisma.Decimal;
  }[] = [];
  // Add all missing dealer/product lines in batches. One upsert per product held
  // the publication transaction open for hundreds of network round trips.
  const products = new Map(s.products.map((p) => [p.id, p]));
  const additions: Prisma.PlanLineCreateManyInput[] = [];
  for (const d of s.dealers) {
    if (heldIds.has(d.dealerId)) continue;
    const existing = new Set(d.lines.map((l) => l.productId));
    for (const [productId] of projection.totals.get(d.dealerId) ?? []) {
      if (existing.has(productId)) continue;
      const p = products.get(productId)!;
      additions.push({
        id: randomUUID(),
        planDealerId: d.planDealerId,
        productId,
        isAutoAdded: true,
        rateSnapshot: p.rate,
        nbvPercentSnapshot: p.nbvPercent,
      });
    }
  }
  if (additions.length) {
    for (let offset = 0; offset < additions.length; offset += 500)
      await db.planLine.createMany({
        data: additions.slice(offset, offset + 500),
        skipDuplicates: true,
      });
    const lines = await db.planLine.findMany({
      where: { planDealerId: { in: [...new Set(additions.map((l) => l.planDealerId))] } },
      select: { id: true, productId: true, planDealerId: true },
    });
    const byDealer = new Map<string, typeof lines>();
    for (const line of lines) {
      const bucket = byDealer.get(line.planDealerId) ?? [];
      bucket.push(line);
      byDealer.set(line.planDealerId, bucket);
    }
    for (const d of s.dealers)
      if (byDealer.has(d.planDealerId)) d.lines = byDealer.get(d.planDealerId)!;
  }
  progress("plan_lines_ready", additions.length);
  const merges = new Map(s.products.map((p) => [p.id, p.mergedIntoId]));
  for (const d of s.dealers) {
    if (heldIds.has(d.dealerId)) continue;
    const totals = projection.totals.get(d.dealerId) ?? new Map();
    // Merge source rows into their existing survivor line, and zero any old merged source actuals.
    for (const l of d.lines) {
      const t =
        terminalSurvivor(l.productId, merges) === l.productId ? totals.get(l.productId) : undefined;
      writes.push({
        planLineId: l.id,
        monthId: d.monthId,
        qty: t?.qty ?? new D(0),
        amount: t?.amount ?? new D(0),
      });
    }
  }
  let changedRows = 0;
  const changes: {
    dealer: string;
    product: string;
    beforeQty: string;
    quantity: string;
    beforeAmount: string;
    amount: string;
  }[] = [];
  const lineMeta = new Map(
    s.dealers.flatMap((d) =>
      d.lines.map(
        (l) =>
          [
            l.id,
            {
              dealer: d.name,
              product: products.get(l.productId)?.name ?? "Product",
            },
          ] as const,
      ),
    ),
  );
  // One calendar month can cover more than PostgreSQL/Prisma's 32,767 bind
  // parameters across all plans. Keep each read bounded and scoped to its
  // exact season month, inside the same publication transaction.
  const linesByMonth = new Map<string, Set<string>>();
  for (const w of writes) {
    const lines = linesByMonth.get(w.monthId) ?? new Set<string>();
    lines.add(w.planLineId);
    linesByMonth.set(w.monthId, lines);
  }
  // MonthlyEntry.saleQty is a whole number on production: round each plan line's quantity exactly like the
  // Sales Register upload (Math.round). The exact quantity stays on TallySalesActual for Territory Plan.
  const whole = (qty: Prisma.Decimal) => new D(Math.round(Number(qty.toString())));
  const old = new Map<string, { saleQty: number; saleValue: Prisma.Decimal | null }>();
  for (const [seasonMonthId, ids] of linesByMonth) {
    const lines = [...ids];
    for (let offset = 0; offset < lines.length; offset += 1000) {
      const previous = await db.monthlyEntry.findMany({
        where: { planLineId: { in: lines.slice(offset, offset + 1000) }, seasonMonthId },
        select: { planLineId: true, seasonMonthId: true, saleQty: true, saleValue: true },
      });
      for (const p of previous) old.set(p.planLineId + ":" + p.seasonMonthId, p);
    }
  }
  progress("previous_actuals_read", old.size);
  const changedWrites: typeof writes = [];
  for (const w of writes) {
    const p = old.get(w.planLineId + ":" + w.monthId);
    if (!new D(p?.saleQty ?? 0).eq(whole(w.qty)) || !new D(p?.saleValue ?? 0).eq(w.amount)) {
      changedRows++;
      changedWrites.push(w);
      if (changes.length < 100)
        changes.push({
          ...lineMeta.get(w.planLineId)!,
          beforeQty: new D(p?.saleQty ?? 0).toString(),
          quantity: whole(w.qty).toString(),
          beforeAmount: new D(p?.saleValue ?? 0).toFixed(2),
          amount: w.amount.toFixed(2),
        });
    } else if (p?.saleValue === null) changedWrites.push(w);
  }
  progress("actuals_compared", changedWrites.length);
  for (let offset = 0; offset < changedWrites.length; offset += 250) {
    const batch = changedWrites.slice(offset, offset + 250);
    if (!batch.length) continue;
    await db.$executeRaw(
      Prisma.sql`INSERT INTO "MonthlyEntry" ("id","planLineId","seasonMonthId","planQty","saleQty","saleValue","createdAt","updatedAt") VALUES ${Prisma.join(batch.map((w) => Prisma.sql`(${randomUUID()},${w.planLineId},${w.monthId},0,${whole(w.qty).toString()}::integer,${w.amount.toString()}::numeric,NOW(),NOW())`))} ON CONFLICT ("planLineId","seasonMonthId") DO UPDATE SET "saleQty"=EXCLUDED."saleQty","saleValue"=EXCLUDED."saleValue","updatedAt"=NOW()`,
    );
  }
  progress("actuals_saved", changedWrites.length);
  const summary = {
    voucherCount: result.vouchers.length,
    productLines: result.vouchers.reduce((n, v) => n + v.items.length, 0),
    updatedRows: writes.length,
    changedRows,
    changes,
    held: projection.held,
    zeroed: projection.zeroed,
    unallocatedCredits: projection.unallocated,
    unmappedVouchers: projection.unmappedVouchers,
    unmatchedProductLines: projection.unmatchedProductLines,
    unmatchedProducts: projection.unmatchedProducts,
    productReviewVersion: projection.productReviewVersion,
    pendingProducts: projection.pendingProducts,
    productUnits: projection.productUnits,
    controlMarkerCount: result.controlMarkerCount,
  };
  const snap = await db.tallySalesSnapshot.upsert({
    where: { connectionId_monthKey: { connectionId: c.id, monthKey: job.monthKey } },
    create: {
      connectionId: c.id,
      monthKey: job.monthKey,
      fromDate: job.fromDate,
      throughDate: job.throughDate,
      observedAt: new Date(result.observedAt),
      sourceHash: result.sourceHash,
      jobId: job.id,
      summary,
    },
    update: {
      fromDate: job.fromDate,
      throughDate: job.throughDate,
      observedAt: new Date(result.observedAt),
      sourceHash: result.sourceHash,
      jobId: job.id,
      summary,
    },
  });
  if (s.includeCompanyActuals) {
    // A successful company read replaces this month's dealer/product totals. A dealer
    // held for mapping review keeps the last verified amounts for this same month.
    const actualDealerIds = [
      ...snap.actualDealerIds.filter((id) => heldIds.has(id)),
      ...s.salesDealers.filter((d) => !heldIds.has(d.id)).map((d) => d.id),
    ].sort();
    await db.tallySalesSnapshot.update({ where: { id: snap.id }, data: { actualDealerIds } });
    await db.tallySalesActual.deleteMany({
      where: { snapshotId: snap.id, dealerId: { notIn: [...heldIds] } },
    });
    const actuals = [...projection.totals].flatMap(([dealerId, rows]) =>
      heldIds.has(dealerId)
        ? []
        : [...rows].map(([productId, total]) => ({
            snapshotId: snap.id,
            dealerId,
            productId,
            quantity: total.qty,
            amount: total.amount,
          })),
    );
    for (let offset = 0; offset < actuals.length; offset += 500)
      await db.tallySalesActual.createMany({ data: actuals.slice(offset, offset + 500) });
  }
  await db.tallySalesVoucher.deleteMany({ where: { snapshotId: snap.id } });
  const vouchers = result.vouchers.map(({ items, ledgerEntries, ...v }) => ({
    id: randomUUID(),
    snapshotId: snap.id,
    ...v,
    ledgerEntries,
  }));
  for (let i = 0; i < vouchers.length; i += 250)
    await db.tallySalesVoucher.createMany({ data: vouchers.slice(i, i + 250) });
  const items = result.vouchers.flatMap((v, index) =>
    v.items.map((item) => ({ ...item, voucherId: vouchers[index].id })),
  );
  for (let i = 0; i < items.length; i += 500)
    await db.tallySalesItem.createMany({ data: items.slice(i, i + 500) });
  progress("bill_details_saved", items.length);
  return summary;
}
const hash = z.string().regex(/^[a-f0-9]{64}$/),
  identity = { jobId: z.string().uuid(), leaseToken: z.string().regex(/^[A-Za-z0-9_-]{40,100}$/) };
const manifest = z
  .object({
    chunks: z.number().int().min(1).max(256),
    bytes: z.number().int().min(1).max(LIMIT),
    sha256: hash,
  })
  .strict();
const inputSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("claim"), requestId: z.string().uuid() }).strict(),
  z.object({ action: z.literal("heartbeat") }).strict(),
  z.object({ action: z.literal("begin"), ...identity, manifest }).strict(),
  z
    .object({
      action: z.literal("chunk"),
      ...identity,
      sequence: z.number().int().min(0).max(255),
      hash,
      data: z
        .string()
        .min(1)
        .max(32768)
        .regex(/^[\x20-\x7e]+$/),
    })
    .strict(),
  z.object({ action: z.literal("complete"), ...identity }).strict(),
  z
    .object({ action: z.literal("fail"), ...identity, code: z.string().regex(/^[A-Z_]{1,80}$/) })
    .strict(),
]);
const MINUTE = 60_000;
/**
 * The current month is read again after each Daybook read of it: the connector then has the vouchers already
 * and asks Tally only for the ledger names. Without the Daybook, Sales keeps its own quarter of an hour.
 */
async function salesDue(db: Tx, connectionId: string, monthKey: string, last: { createdAt: Date; completedAt: Date | null }, now: Date) {
  const since = +now - +(last.completedAt ?? last.createdAt);
  if (!daybookSyncEnabled()) return since >= 15 * MINUTE;
  const daybook = await db.tallyDaybookJob.findFirst({
    where: { connectionId, monthKey, ledgerOnly: false, status: "SUCCEEDED", completedAt: { gt: last.createdAt } },
    select: { id: true },
  });
  return !!daybook || since >= 20 * MINUTE;
}

export async function salesAgent(req: Request, raw: unknown) {
  assertSalesEnabled();
  const input = inputSchema.parse(raw),
    auth = await authenticateConnector(req);
  const reply = await prisma.$transaction(
    async (db) => {
      const c = await lockConnector(db, auth.agentId, auth.presented),
        now = new Date(),
        today = indiaDay(now);
      await db.tallyConnection.update({ where: { id: c.id }, data: { lastSeenAt: now } });
      if (input.action === "heartbeat") return { ok: true };
      const jobReply = async (
        j: {
          id: string;
          monthKey: string;
          fromDate: string;
          throughDate: string;
          leaseExpiresAt: Date | null;
          manifest: unknown;
          scopeHash: string | null;
        },
        cachedScope?: Scope,
      ) => {
        if (j.manifest) throw new ApiError(409, "Replay the saved sales upload before claiming");
        const current = cachedScope ?? (await scope(db, j.monthKey));
        if (current.fingerprint !== j.scopeHash) {
          await db.tallySalesJob.update({
            where: { id: j.id },
            data: { status: "FAILED", error: "SCOPE_CHANGED" },
          });
          return { job: null };
        }
        const aliases = [
          ...new Set([
            ...current.names.map((n) => n.name),
            ...(current.missingLedgerAsZero ? [c.anchorName] : []),
          ]),
        ];
        // Include the pinned anchor in the same ledger collection: an empty/incorrect
        // export must never be accepted as proof that every requested dealer is absent.
        if (aliases.length > 2000 || Buffer.byteLength(JSON.stringify(aliases), "utf8") > 100000)
          throw new ApiError(422, "Sales dealer scope requires a smaller reviewed batch");
        const leaseToken = token();
        await db.tallySalesJob.update({
          where: { id: j.id },
          data: { leaseHash: hashSales(leaseToken) },
        });
        return {
          job: {
            id: j.id,
            leaseToken,
            operation: "sales.sync.v1",
            companyName: c.companyName,
            anchorName: c.anchorName,
            anchorGuid: c.anchorGuid,
            monthKey: j.monthKey,
            fromDate: j.fromDate,
            throughDate: j.throughDate,
            aliases,
          },
        };
      };
      if (input.action === "claim") {
        await db.tallySalesJob.updateMany({
          where: { connectionId: c.id, status: "RUNNING", leaseExpiresAt: { lte: now } },
          data: { status: "FAILED", error: "LEASE_EXPIRED", completedAt: now },
        });
        const prior = await db.tallySalesJob.findUnique({
          where: {
            connectionId_claimRequestId: { connectionId: c.id, claimRequestId: input.requestId },
          },
        });
        if (prior) return prior.status === "RUNNING" ? jobReply(prior) : { job: null };
        if (await db.tallySalesJob.findFirst({ where: { connectionId: c.id, status: "RUNNING" } }))
          return { job: null };
        let job = await db.tallySalesJob.findFirst({
          where: { connectionId: c.id, status: "QUEUED" },
          orderBy: [{ createdAt: "asc" }, { monthKey: "asc" }, { id: "asc" }],
        });
        {
          const current = today.slice(0, 7),
            last = await db.tallySalesJob.findFirst({
              where: { connectionId: c.id, monthKey: current, manual: false },
              orderBy: { createdAt: "desc" },
            });
          const due =
            current >= firstTallyMonth(today) &&
            current <= tallyYear(today).to.slice(0, 7) &&
            (!last || (await salesDue(db, c.id, current, last, now)));
          if (!job && !due) return { job: null };
          if (!job || (job.monthKey !== current && due)) {
            let period;
            try {
              period = salesPeriod(current, today);
            } catch {
              return { job: null };
            }
            job = await db.tallySalesJob.create({ data: { connectionId: c.id, ...period } });
          }
        }
        // A current-month request queued yesterday must read through today, rather than publish a stale end date.
        const period = salesPeriod(job.monthKey, today),
          current = await scope(db, job.monthKey);
        if (!current.includeCompanyActuals && !current.dealers.length) {
          await db.tallySalesJob.update({
            where: { id: job.id },
            data: {
              status: "SUCCEEDED",
              completedAt: now,
              summary: { updatedRows: 0, changedRows: 0, held: [], noEligiblePlans: true },
            },
          });
          return { job: null };
        }
        job = await db.tallySalesJob.update({
          where: { id: job.id },
          data: {
            ...period,
            status: "RUNNING",
            claimRequestId: input.requestId,
            scope: { fingerprint: current.fingerprint },
            scopeHash: current.fingerprint,
            leaseExpiresAt: new Date(+now + 20 * 60 * 1000),
          },
        });
        return jobReply(job, current);
      }
      const job = await db.tallySalesJob.findUnique({ where: { id: input.jobId } });
      if (
        !job ||
        job.connectionId !== c.id ||
        !job.leaseHash ||
        !timingSafeEqual(Buffer.from(job.leaseHash), Buffer.from(hashSales(input.leaseToken)))
      )
        throw new ApiError(409, "Sales attempt is no longer active");
      if (job.status === "SUCCEEDED" && input.action === "complete")
        return { ok: true, duplicate: true };
      if (job.status !== "RUNNING" || !job.leaseExpiresAt || job.leaseExpiresAt <= now)
        throw new ApiError(409, "Sales lease expired");
      if (input.action === "fail") {
        await db.tallySalesJob.update({
          where: { id: job.id },
          data: { status: "FAILED", completedAt: now, error: input.code },
        });
        await db.tallySalesChunk.deleteMany({ where: { jobId: job.id } });
        return { ok: true };
      }
      if (input.action === "begin") {
        if (job.manifest && JSON.stringify(job.manifest) !== JSON.stringify(input.manifest)) {
          const old = manifest.parse(job.manifest);
          if (
            old.bytes !== input.manifest.bytes ||
            old.chunks !== input.manifest.chunks ||
            old.sha256 !== input.manifest.sha256
          )
            throw new ApiError(409, "Sales manifest changed");
        }
        await db.tallySalesJob.update({
          where: { id: job.id },
          data: { manifest: input.manifest },
        });
        return { ok: true };
      }
      const m = manifest.parse(job.manifest);
      if (input.action === "chunk") {
        if (input.sequence >= m.chunks || hashSales(input.data) !== input.hash)
          throw new ApiError(422, "Sales chunk rejected");
        const old = await db.tallySalesChunk.findUnique({
          where: { jobId_sequence: { jobId: job.id, sequence: input.sequence } },
        });
        if (old && old.hash !== input.hash) throw new ApiError(409, "Sales chunk changed");
        await db.tallySalesChunk.upsert({
          where: { jobId_sequence: { jobId: job.id, sequence: input.sequence } },
          create: { jobId: job.id, sequence: input.sequence, hash: input.hash, data: input.data },
          update: {},
        });
        return { ok: true };
      }
      const chunks = await db.tallySalesChunk.findMany({
          where: { jobId: job.id },
          orderBy: { sequence: "asc" },
        }),
        payload = chunks.map((c) => c.data).join("");
      if (
        chunks.length !== m.chunks ||
        chunks.some((c, i) => c.sequence !== i) ||
        payload.length !== m.bytes ||
        hashSales(payload) !== m.sha256
      )
        throw new ApiError(422, "Incomplete sales snapshot");
      const current = await scope(db, job.monthKey);
      let rejection: string | null = current.fingerprint !== job.scopeHash ? "SCOPE_CHANGED" : null;
      if (
        (!job.manual && job.monthKey !== today.slice(0, 7)) ||
        job.throughDate !== salesPeriod(job.monthKey, today).throughDate
      )
        rejection = "SALES_DATE_CHANGED";
      let result: SalesResult | null = null;
      if (!rejection) {
        try {
          result = validateSales(
            JSON.parse(payload),
            { ...job, companyName: c.companyName, anchorGuid: c.anchorGuid },
            now,
          );
          if (
            current.missingLedgerAsZero &&
            !result.ledgers.some(
              (l) => l.name === c.anchorName && l.guid.toLowerCase() === c.anchorGuid.toLowerCase(),
            )
          )
            rejection = "SALES_LEDGER_COVERAGE_NOT_VERIFIED";
        } catch {
          rejection = "SALES_DATA_REJECTED";
        }
      }
      if (rejection || !result) {
        await db.tallySalesJob.update({
          where: { id: job.id },
          data: { status: "FAILED", error: rejection ?? "SALES_DATA_REJECTED", completedAt: now },
        });
        await db.tallySalesChunk.deleteMany({ where: { jobId: job.id } });
        // Commit the failed state before returning a stale-attempt response. Values remain untouched.
        return { rejected: true };
      }
      await lockSalesMonth(db, job.monthKey);
      const summary = await publish(db, c, job, result, current);
      await db.tallySalesJob.update({
        where: { id: job.id },
        data: { status: "SUCCEEDED", completedAt: now, resultHash: m.sha256, summary },
      });
      await db.tallySalesChunk.deleteMany({ where: { jobId: job.id } });
      return { ok: true };
    },
    {
      timeout: 55000,
      maxWait: 10000,
      isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
    },
  );
  if ("rejected" in reply)
    throw new ApiError(409, "Sales attempt ended without changing actuals; request a fresh read");
  return reply;
}
function checkedPeriod(monthKey: string) {
  try {
    return salesPeriod(monthKey, indiaDay());
  } catch {
    throw new ApiError(
      422,
      `Choose a current or earlier month in the approved financial year (${monthText(tallyYear().from)}–${monthText(tallyYear().to)})`,
    );
  }
}
export async function requestSalesRefresh(ctx: AuthContext, monthKey: string, toMonth = monthKey) {
  assertSalesEnabled();
  assertTallyPermission(ctx, "refresh");
  let months: string[];
  try {
    months = salesMonths(monthKey, toMonth, indiaDay());
  } catch (error) {
    throw new ApiError(422, (error as Error).message);
  }
  return prisma.$transaction(
    async (db) => {
      const c = await db.tallyConnection.findFirst({ where: { enabled: true } });
      if (!c) throw new ApiError(409, "Configure the office connector first");
      await db.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${c.id}))`;
      const jobs = [];
      for (const key of months) {
        const existing = await db.tallySalesJob.findFirst({
          where: { connectionId: c.id, monthKey: key, status: { in: ["QUEUED", "RUNNING"] } },
        });
        const row =
          existing ??
          (await db.tallySalesJob.create({
            data: { connectionId: c.id, ...checkedPeriod(key), manual: true },
          }));
        jobs.push({ monthKey: key, jobId: row.id, status: row.status });
      }
      return { jobId: jobs[0].jobId, jobs };
    },
    { timeout: 20000 },
  );
}
export async function salesRangeStatus(ctx: AuthContext, fromMonth: string, toMonth: string) {
  assertSalesEnabled();
  assertTallyPermission(ctx);
  let months: string[];
  try {
    months = salesMonths(fromMonth, toMonth, indiaDay());
  } catch (error) {
    throw new ApiError(422, (error as Error).message);
  }
  const c = await prisma.tallyConnection.findFirst({
    where: { enabled: true },
    select: { id: true, lastSeenAt: true },
  });
  if (!c) return { configured: false, months: [] };
  const [jobs, snapshots] = await Promise.all([
    prisma.tallySalesJob.findMany({
      where: { connectionId: c.id, monthKey: { in: months } },
      orderBy: { createdAt: "desc" },
      distinct: ["monthKey"],
      select: {
        id: true,
        monthKey: true,
        status: true,
        error: true,
        leaseExpiresAt: true,
        summary: true,
      },
    }),
    prisma.tallySalesSnapshot.findMany({
      where: { connectionId: c.id, monthKey: { in: months } },
      select: { monthKey: true, observedAt: true },
    }),
  ]);
  return {
    configured: true,
    lastSeenAt: c.lastSeenAt,
    months: months.map((monthKey) => ({
      monthKey,
      job: (() => {
        const job = jobs.find((j) => j.monthKey === monthKey);
        if (!job) return null;
        const { summary, ...info } = job;
        return {
          ...info,
          noEligiblePlans: !!(
            summary &&
            typeof summary === "object" &&
            !Array.isArray(summary) &&
            summary.noEligiblePlans
          ),
        };
      })(),
      observedAt: snapshots.find((s) => s.monthKey === monthKey)?.observedAt ?? null,
    })),
  };
}

export async function salesStatus(ctx: AuthContext, monthKey: string) {
  assertSalesEnabled();
  assertTallyPermission(ctx);
  checkedPeriod(monthKey);
  const c = await prisma.tallyConnection.findFirst({
    where: { enabled: true },
    select: { id: true },
  });
  if (!c) return { configured: false };
  const [job, snapshot] = await Promise.all([
    prisma.tallySalesJob.findFirst({
      where: { connectionId: c.id, monthKey },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        status: true,
        createdAt: true,
        completedAt: true,
        leaseExpiresAt: true,
        error: true,
        summary: true,
      },
    }),
    prisma.tallySalesSnapshot.findUnique({
      where: { connectionId_monthKey: { connectionId: c.id, monthKey } },
      select: { observedAt: true, fromDate: true, throughDate: true, summary: true },
    }),
  ]);
  return { configured: true,
    job: job ? { ...job, summary: salesReportingSummary(job.summary) } : null,
    snapshot: snapshot ? { ...snapshot, summary: salesReportingSummary(snapshot.summary) } : null,
  };
}
