import "server-only";

import { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { ApiError, type AuthContext } from "@/lib/http";
import { getCurrentOwnerByDealer } from "@/lib/scope";
import { assertTallyPermission } from "@/features/tally/service.server";
import { indiaDay } from "@/features/tally/billwise";
import { salesPartyNames } from "@/features/tally/sales-party-names";
import type { DaybookCredit } from "@/features/tally/daybook-preview";
import { buildDealerBills, type BillDealer, type SalesBill } from "./dealer-bills";

const transactionOptions = { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead, timeout: 20000 };
const activeConnection = (db: Prisma.TransactionClient) => db.tallyConnection.findFirst({
  where: { enabled: true }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], select: { id: true },
});

type AgingCoverage = { dealerId: string; snapshotDealerId: string; asOf: string; outstanding: string; openBills: number };
async function verifiedAging(db: Prisma.TransactionClient, connectionId: string, dealerId?: string) {
  const firstOfMonth = indiaDay().slice(0, 7) + "-01";
  return db.$queryRaw<AgingCoverage[]>(Prisma.sql`
    WITH latest AS (
      SELECT DISTINCT ON (d."dealerId") d.id, d."dealerId", d.outstanding, s."cutoffDate",
        coalesce((s.summary::jsonb->'zeroedUnavailableDealerIds') ? d."dealerId", false) AS unavailable
      FROM "AgingSnapshotDealer" d JOIN "AgingSnapshot" s ON s.id = d."snapshotId"
      JOIN "TallySyncJob" j ON j.id = s."tallyJobId"
      WHERE s.source = 'TALLY' AND j."connectionId" = ${connectionId} AND j.status = 'COMPLETE'
        AND s."cutoffDate" >= ${firstOfMonth}::date
        ${dealerId ? Prisma.sql`AND d."dealerId" = ${dealerId}` : Prisma.empty}
      ORDER BY d."dealerId", s."cutoffDate" DESC, s."sourceObservedAt" DESC NULLS LAST, s."createdAt" DESC, d.id
    )
    SELECT l."dealerId", l.id AS "snapshotDealerId", to_char(l."cutoffDate", 'YYYY-MM-DD') AS "asOf",
      l.outstanding::text AS outstanding,
      (SELECT count(*)::int FROM "AgingSnapshotBill" b WHERE b."snapshotDealerId" = l.id AND b.amount > 0) AS "openBills"
    FROM latest l WHERE NOT l.unavailable
  `);
}

export async function listBillDealers(ctx: AuthContext): Promise<{ dealers: BillDealer[]; connected: boolean }> {
  assertTallyPermission(ctx);
  return prisma.$transaction(async db => {
    const connection = await activeConnection(db);
    if (!connection) return { dealers: [], connected: false };
    const [dealers, coverage] = await Promise.all([
      db.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
      verifiedAging(db, connection.id),
    ]);
    const ownerIds = await getCurrentOwnerByDealer(dealers.map(dealer => dealer.id), db);
    const officers = await db.user.findMany({
      where: { id: { in: [...new Set(ownerIds.values())] }, deletedAt: null },
      select: { id: true, name: true, group: { select: { id: true, name: true } } },
    });
    const officerById = new Map(officers.map(officer => [officer.id, officer]));
    const agingByDealer = new Map(coverage.map(row => [row.dealerId, row]));
    const rows = dealers.map(dealer => {
      const officer = officerById.get(ownerIds.get(dealer.id) ?? "");
      const aging = agingByDealer.get(dealer.id);
      return {
        ...dealer, state: officer?.group ?? null, officer: officer ? { id: officer.id, name: officer.name } : null,
        openBills: aging?.openBills ?? null, outstanding: aging?.outstanding ?? null, balanceAsOf: aging?.asOf ?? null,
      };
    });
    rows.sort((a, b) => (b.openBills ?? -1) - (a.openBills ?? -1) || a.name.localeCompare(b.name));
    return { dealers: rows, connected: true };
  }, transactionOptions);
}

type SavedSale = Omit<SalesBill, "references"> & { alterId: string; observedAt: Date };
type DaybookSale = { voucher: SalesBill & { alterId: string }; observedAt: Date };
type DaybookMonth = { id: string; fromDate: string; throughDate: string; coverage: string | null; products: string | null };

export async function getDealerBillHistory(ctx: AuthContext, dealerId: string) {
  assertTallyPermission(ctx);
  return prisma.$transaction(async db => {
    const [connection, dealers, aliases] = await Promise.all([
      activeConnection(db),
      db.dealer.findMany({ where: { deletedAt: null }, select: { id: true, name: true } }),
      db.dealerAlias.findMany({ select: { tallyName: true, systemDealerId: true } }),
    ]);
    if (!dealers.some(dealer => dealer.id === dealerId)) throw new ApiError(404, "Dealer not found");
    if (!connection) throw new ApiError(409, "Connect Tally to view dealer bills");
    const parties = salesPartyNames(dealers, aliases, true)
      .filter(entry => entry.dealerIds.length === 1 && entry.dealerIds[0] === dealerId)
      .map(entry => entry.name);
    const [agingRows, months, sales] = await Promise.all([
      verifiedAging(db, connection.id, dealerId),
      db.$queryRaw<DaybookMonth[]>`
        SELECT DISTINCT ON ("monthKey") id, "fromDate", "throughDate", summary->>'coverage' AS coverage,
          summary->'_daybookProducts'->'capture'->>'status' AS products
        FROM "TallyDaybookJob"
        WHERE "connectionId" = ${connection.id} AND status = 'SUCCEEDED' AND "completedAt" IS NOT NULL
        ORDER BY "monthKey", "completedAt" DESC, id DESC
      `,
      parties.length ? db.$queryRaw<SavedSale[]>`
        SELECT v.guid,v."billNumber",v."billDate",v."typeName",v."partyName",v."ledgerEntries",
          v.cancelled,v.optional,v."alterId",s."observedAt"
        FROM "TallySalesVoucher" v JOIN "TallySalesSnapshot" s ON s.id = v."snapshotId"
        WHERE s."connectionId" = ${connection.id} AND v.family = 'Sales'
          AND v."partyName" IN (${Prisma.join(parties)})
      ` : [],
    ]);
    const aging = agingRows[0];
    const jobIds = months.map(month => month.id);
    const [pending, daybookSales, credits] = await Promise.all([
      aging ? db.agingSnapshotBill.findMany({
        where: { snapshotDealerId: aging.snapshotDealerId, amount: { gt: 0 } },
        select: { id: true, refNo: true, billDate: true, dueDate: true, amount: true },
      }) : [],
      jobIds.length && parties.length ? db.$queryRaw<DaybookSale[]>`
        SELECT v AS voucher, j."completedAt" AS "observedAt"
        FROM "TallyDaybookJob" j
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(j.summary->'_daybookProducts'->'capture'->'vouchers','[]'::jsonb)) v
        WHERE j.id IN (${Prisma.join(jobIds)}) AND v->>'family' = 'Sales'
          AND v->>'partyName' IN (${Prisma.join(parties)})
      ` : [],
      jobIds.length && parties.length ? db.$queryRaw<{ voucher: DaybookCredit }[]>`
        SELECT DISTINCT ON (lower(v->>'guid')) v AS voucher
        FROM "TallyDaybookJob" j
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(j.summary->'dealerRows','[]'::jsonb)) d
        CROSS JOIN LATERAL jsonb_array_elements(coalesce(d->'creditVouchers','[]'::jsonb)) v
        WHERE j.id IN (${Prisma.join(jobIds)}) AND v->>'ledgerName' IN (${Prisma.join(parties)})
        ORDER BY lower(v->>'guid'), j."completedAt" DESC, j.id DESC
      ` : [],
    ]);
    const sourceByGuid = new Map<string, { invoice: SalesBill; alterId: string; observedAt: Date }>();
    for (const sale of [...sales].sort((a, b) => +a.observedAt - +b.observedAt)) {
      sourceByGuid.set(sale.guid.toLowerCase(), { invoice: { ...sale, references: [] }, alterId: sale.alterId, observedAt: sale.observedAt });
    }
    for (const { voucher, observedAt } of [...daybookSales].sort((a, b) => +a.observedAt - +b.observedAt)) {
      const key = voucher.guid.toLowerCase();
      const current = sourceByGuid.get(key);
      if (!current || BigInt(voucher.alterId) > BigInt(current.alterId) ||
        (voucher.alterId === current.alterId && observedAt >= current.observedAt)) {
        sourceByGuid.set(key, { invoice: voucher, alterId: voucher.alterId, observedAt });
      } else if (voucher.alterId === current.alterId && voucher.billDate === current.invoice.billDate) {
        current.invoice.references = voucher.references;
      }
    }
    return buildDealerBills({
      invoices: [...sourceByGuid.values()].map(row => row.invoice),
      aging: pending.map(bill => ({
        id: bill.id, reference: bill.refNo, pending: bill.amount.toFixed(2),
        billDate: bill.billDate?.toISOString().slice(0, 10) ?? null,
        dueDate: bill.dueDate?.toISOString().slice(0, 10) ?? null,
      })),
      agingAsOf: aging?.asOf ?? null, credits: credits.map(row => row.voucher),
      coverage: months.filter(month => month.coverage === "all_vouchers" && month.products === "complete"),
    });
  }, transactionOptions);
}
